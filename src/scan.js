import { readdirSync, readFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

// sudo with its flags (and a flag's value, as in -u root), then env with its flags: each may come first.
const PREFIX = String.raw`(?:sudo\s+(?:-\S+\s+(?:[^-\s]\S*\s+)??)*)?(?:(?:\S*\/)?env\s+(?:-\S+\s+)*)?`
// A shell, also given by path.
const SHELL = String.raw`${PREFIX}(?:\S*\/)?(?:ba|z|da)?sh\b`
// What runs the text piped into it: a shell, Python, Node, Perl or Ruby.
const RUNNER = String.raw`${PREFIX}(?:\S*\/)?(?:(?:ba|z|da)?sh|python3?|node|perl|ruby)\b`

// Download, then run: curl saving to a file (wget always does), then a shell given a file later on the line. Two
// steps, so the scan stays linear in the line's length.
const SAVES_DOWNLOAD = /\bcurl\b[^\n;&|]*?\s(?:-[a-zA-Z]*[oO]|--output|--remote-name)|\bwget\b/
const RUNS_FILE = new RegExp(String.raw`(?:&&|;)\s*${SHELL}\s+(?:-\S+\s+)*[^-\s]`)
const downloadThenRun = {
  test(text) {
    const saved = SAVES_DOWNLOAD.exec(text)
    return saved !== null && RUNS_FILE.test(text.slice(saved.index + saved[0].length))
  },
}

// A recursive rm with `/`, `~` or $HOME as any of its targets, in one command: up to a `;`, `&` or `|`.
const RECURSIVE_FLAG = /^(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)$/
const HOME_WORD = /^["']?(?:\/|~|\$HOME|\$\{HOME\})\/?\*?["']?\)?$/
const deletesHome = {
  test(text) {
    return text.split(/[;&|]/).some(command => {
      const at = command.search(/\brm\s/)
      if (at === -1) return false
      const words = command.slice(at + 3).trim().split(/\s+/)
      return words.some(word => RECURSIVE_FLAG.test(word)) && words.some(word => HOME_WORD.test(word))
    })
  },
}

// Each rule's patterns: anything with a test(text), so a regular expression or one of the checks above.
const LINE_RULES = [
  ['download-run', [
    new RegExp(String.raw`\b(?:curl|wget)\b[^\n|]*\|\s*${RUNNER}`),
    new RegExp(String.raw`\b(?:eval|(?:ba|z)?sh\s+-c)\s+["']?\$\((?:curl|wget)\b`),
    new RegExp(String.raw`base64\s+(?:-d|--decode)\b[^\n|]*\|\s*${RUNNER}`),
    // Process substitution, as in `bash <(curl …)`: a download read by a shell, `source` or `.` earlier in the
    // command. The lookbehind runs only where `<(curl` is.
    new RegExp(String.raw`<\(\s*(?:curl|wget)\b(?<=(?:^|[\s;&|(])(?:\S*\/)?(?:(?:ba|z|da)?sh|source|\.)\s[^\n;&|]*<\(\s*(?:curl|wget))`),
    downloadThenRun,
  ]],
  ['secrets-path', [/\.ssh\b|\.aws\/credentials|\.netrc\b|\.npmrc\b|\.gnupg\b|\bkeychains?\b/i]],
  ['sends-data', [
    // A data, form or upload flag, alone or last in a group of short flags such as -sd.
    /\bcurl\b[^\n]*\s(?:-[a-zA-Z]*[dFT]|--data(?:-[a-z]+)?|--form(?:-string)?|--upload-file|--json)(?=[\s='"@]|$)/,
    /\bnc\s+-/,
  ]],
  ['deletes-home', [deletesHome]],
  ['skips-safety', [/--dangerously[\w-]*|--no-verify\b|bypassPermissions|--yolo\b/]],
]
const INSTALL_HOOKS = ['preinstall', 'install', 'postinstall']
// Text a person cannot see that a model or a terminal reads: every default-ignorable and format character (zero-width,
// bidirectional, tag, variation selector, soft hyphen, Hangul filler), and the C0 and C1 controls but tab and line
// feed. A CRLF end is cut before the scan, so only a carriage return that no line feed follows is found.
const INVISIBLE_CLASS = String.raw`[\p{Default_Ignorable_Code_Point}\p{Cf}\u0000-\u0008\u000b-\u001f\u007f-\u009f]`
const INVISIBLE = new RegExp(INVISIBLE_CLASS, 'gu')
const IS_INVISIBLE = new RegExp(`^${INVISIBLE_CLASS}$`, 'u')
const JOINER = '\u200d'
const EMOJI_SELECTOR = '\ufe0f'

// 128 bits: the ids are public, and text whose hash matches an accepted id would pass `plugin check`.
const hashOf = data => createHash('sha256').update(data).digest('hex').slice(0, 32)

function filesIn(folder, prefix = '') {
  const found = []
  const entries = readdirSync(join(folder, prefix), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))
  for (const entry of entries) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) found.push(...filesIn(folder, path))
    else if (lstatSync(join(folder, path)).isFile()) found.push(path)
  }
  return found
}

// One finding per install hook, reported at the line that names it; when the name is escaped in the file, at the
// `scripts` line, else line 1. Its text is the hook's name and command, which its id follows.
function* installHooks(lines, text) {
  let scripts
  try {
    scripts = JSON.parse(text).scripts
  } catch {
    for (const [index, line] of lines.entries()) {
      if (INSTALL_HOOKS.some(hook => line.includes(`"${hook}"`))) yield { rule: 'install-script', index, text: line }
    }
    return
  }
  if (typeof scripts !== 'object' || scripts === null || Array.isArray(scripts)) return
  const lineOf = key => Math.max(0, lines.findIndex(line => line.includes(`"${key}"`)))
  for (const hook of INSTALL_HOOKS.filter(name => name in scripts)) {
    const named = lines.findIndex(line => line.includes(`"${hook}"`))
    const command = typeof scripts[hook] === 'string' ? scripts[hook] : JSON.stringify(scripts[hook])
    yield { rule: 'install-script', index: named === -1 ? lineOf('scripts') : named, text: `${hook}: ${command}` }
  }
}

// The code point that ends just before `at`, or ''.
function pointBefore(line, at) {
  if (at <= 0) return ''
  const pair = at > 1 && /[\ud800-\udbff]/.test(line[at - 2]) && /[\udc00-\udfff]/.test(line[at - 1])
  return String.fromCodePoint(line.codePointAt(pair ? at - 2 : at - 1))
}

// A joiner between two pictographs, the first maybe with a skin tone or a VS16 after it, as in 👩🏽‍💻 or ❤️‍🔥.
function joinsEmoji(line, at) {
  const left = pointBefore(line, at) === EMOJI_SELECTOR ? pointBefore(line, at - 1) : pointBefore(line, at)
  const right = String.fromCodePoint(line.codePointAt(at + 1) ?? 0)
  return /[\p{Extended_Pictographic}\p{Emoji_Modifier}]/u.test(left) && /\p{Extended_Pictographic}/u.test(right)
}

// One selector from U+FE00–FE0F right after a visible character picks how that character is drawn. A second one,
// or one after a space or at the start, draws nothing, so a run of them can carry bytes.
function picksStyle(line, at) {
  const left = pointBefore(line, at)
  return /[︀-️]/.test(line[at]) && left !== '' && !/\s/u.test(left) && !IS_INVISIBLE.test(left)
}

function hasInvisible(line) {
  for (const { index } of line.matchAll(INVISIBLE)) {
    if (!(line[index] === JOINER ? joinsEmoji(line, index) : picksStyle(line, index))) return true
  }
  return false
}

// The files GitHub renders as Markdown, in any case: by extension, or by the whole name `contents.lr`. `.scd` is also
// SuperCollider's, so its files are read too.
const MARKDOWN = /(?:\.(?:md|markdown|mdown|mdwn|mkd|mkdn|mkdown|mdtext|mdtxt|livemd|ronn|workbook|mdx|litcoffee|scd)|(?:^|\/)contents\.lr)$/i

// Indentation and container marks (quote, list item) before a line's content.
const CONTAINER_PREFIX = /^(?:[ \t]|>|[-+*](?=[ \t])|\d{1,9}[.)](?=[ \t]))*/
// A fence opener at column 0: 3 or more backticks with none in the info string, or 3 or more tildes.
const FENCE_OPENER = /^(?:(`{3,})[^`]*|(~{3,})[^]*)$/
// As pandoc reads front matter: a `---` line 1 to the next `---` or `...`, with trailing spaces or tabs.
const FRONT_MATTER_OPENER = /^---[ \t]*$/
const FRONT_MATTER_CLOSER = /^(?:---|\.\.\.)[ \t]*$/
// A delimiter to a reader that trims any whitespace.
const LOOSE_DELIMITER = /^(?:---|\.\.\.)\s*$/

// `<!--` through `-->`, with no other comment inside, and only spaces or tabs after it.
function isOneComment(content) {
  const end = content.indexOf('-->', 4)
  return content.startsWith('<!--') && end !== -1 && !content.slice(4, end).includes('<!--') && /^[ \t]*$/.test(content.slice(end + 3))
}

// A line that a renderer might read differently from a fence-by-column-0 reading: an indented or contained fence,
// markup that starts a line, or a comment that does not close on its line.
function unsettlesFences(line) {
  const content = line.slice(CONTAINER_PREFIX.exec(line)[0].length)
  if (/^(?:`{3,}|~{3,})/.test(content)) return true
  if (content.startsWith('<') && !isOneComment(content)) return true
  const last = line.lastIndexOf('<!--')
  return last !== -1 && line.indexOf('-->', last + 4) === -1
}

// A fence mark after indentation or container marks, not at column 0: a renderer may close a fence on it.
const isIndentedFence = line => {
  const prefix = CONTAINER_PREFIX.exec(line)[0]
  return prefix.length > 0 && /^(?:`{3,}|~{3,})/.test(line.slice(prefix.length))
}

// A delimiter only when any whitespace may follow it: GitHub might start or end front matter on it, the scan does not.
const isLooseDelimiter = line => LOOSE_DELIMITER.test(line) && !FRONT_MATTER_CLOSER.test(line)

// Which fence each line of fenced code belongs to (not its opener or closer), and whether the file is plain. Fences
// open and close at column 0 only; a closer is the opener's character, as long, then only spaces or tabs, as in
// CommonMark. No fence opens in front matter. `plain` is false when anything might make a renderer read a fence
// differently: markup in the text or in front matter (GitHub renders front matter it cannot parse as Markdown), an
// indented fence mark anywhere, front matter GitHub might end later (it may take only a bare `---`) or a delimiter
// it might take that the scan does not, or a BOM or a lone CR (`unsettled`: cmark strips a BOM, which can move a
// fence to column 0, and ends a line at a CR, where the scan does not).
function layout(lines, unsettled) {
  const fenceIds = []
  let plain = !unsettled
  let fence = null
  let fences = 0
  let frontEnd = -1
  if (FRONT_MATTER_OPENER.test(lines[0])) {
    frontEnd = lines.findIndex((line, index) => index > 0 && FRONT_MATTER_CLOSER.test(line))
    if (frontEnd !== -1 && lines[frontEnd] !== '---') plain = false
  }
  for (const [index, line] of lines.entries()) {
    if (!plain) break
    if (isLooseDelimiter(line)) plain = false
    if (index <= frontEnd) {
      if (unsettlesFences(line)) plain = false
    } else if (fence) {
      if (isIndentedFence(line)) plain = false
      if (fence.closes.test(line)) fence = null
      else fenceIds[index] = fences
    } else {
      const opener = FENCE_OPENER.exec(line)
      if (opener) {
        const marks = opener[1] ?? opener[2]
        fences += 1
        fence = { closes: new RegExp(`^${marks[0]}{${marks.length},}[ \\t]*$`) }
      } else if (unsettlesFences(line)) {
        plain = false
      }
    }
  }
  return { fenceIds, plain }
}

// HTML comments: GitHub hides them, the agent reads them. Each is reported at the line that opens it, with the
// lines it spans, through the one holding `-->`, as its text. Only a comment wholly inside one fenced block of a
// plain file is let go; every other comment is flagged, inline code and a fence opener's info string included.
function* htmlComments(lines, { fenceIds, plain }) {
  const letGo = (start, end) => plain && fenceIds[start] !== undefined && fenceIds[start] === fenceIds[end]
  let openFrom = null
  for (const [index, line] of lines.entries()) {
    let position = 0
    if (openFrom !== null) {
      const end = line.indexOf('-->')
      if (end === -1) continue
      if (!letGo(openFrom, index)) yield { index: openFrom, text: lines.slice(openFrom, index + 1).join('\n') }
      openFrom = null
      position = end + 3
    }
    let reported = false
    for (;;) {
      const at = line.indexOf('<!--', position)
      if (at === -1) break
      const end = line.indexOf('-->', at + 4)
      if (end === -1) {
        openFrom = index
        break
      }
      if (!reported && !letGo(index, index)) yield { index, text: line }
      reported = true
      position = end + 3
    }
  }
  if (openFrom !== null) yield { index: openFrom, text: lines.slice(openFrom).join('\n') }
}

const DEFINITION_OPENER = /^\[(?:[^\]\\]|\\.)+\]:/
// A definition's destination, on its line or the next, and whether a title starts after it.
const DEFINITION = /^\[(?:[^\]\\]|\\.)+\]:\s*(<[^<>\n]*>|[^\s<]\S*)(\s+["'(])?/
const isBlank = line => line.length === CONTAINER_PREFIX.exec(line)[0].length

// Link reference definitions used as comments, as in `[//]: # (note)`: GitHub shows nothing of a definition, the
// agent reads it. One is a comment when its destination is a fragment (`#…`), `<>` or words in angle brackets,
// or when it has a title; a plain reference link is not. Each is reported at its line with the lines through the next blank line as its text, so
// a title over several lines is in it. Only one in fenced code of a plain file is let go.
function* commentDefinitions(lines, { fenceIds, plain }) {
  for (let index = 0; index < lines.length; index++) {
    if (plain && fenceIds[index] !== undefined) continue
    const content = lines[index].slice(CONTAINER_PREFIX.exec(lines[index])[0].length)
    if (!DEFINITION_OPENER.test(content)) continue
    // Three lines hold a destination and a title's start, so the check stays linear in the file's length.
    const found = DEFINITION.exec([content, ...lines.slice(index + 1, index + 3)].join('\n'))
    if (!found || !(found[2] || /^(?:#|<>$|<.*\s)/.test(found[1]))) continue
    let end = index
    while (end + 1 < lines.length && !isBlank(lines[end + 1])) end++
    yield { index, text: lines.slice(index, end + 1).join('\n') }
    index = end
  }
}

const ESCAPED = new RegExp(INVISIBLE_CLASS, 'gu')

// For anything shown to the owner: every invisible character as an escape, those the scan lets go included, but
// newline and tab.
export const escapeControls = text => text.replace(ESCAPED, char => {
  const code = char.codePointAt(0)
  return code < 0x100 ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code > 0xffff ? `{${code.toString(16)}}` : code.toString(16).padStart(4, '0')}`
})

// A compiled program by its first bytes: ELF, Mach-O (thin or fat), or PE. A fat Mach-O and a Java class share
// a magic number; the fat one's next word is a small architecture count.
function isProgram(data) {
  if (data.length < 8) return false
  const magic = data.readUInt32BE(0)
  if (magic === 0x7f454c46) return true
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic)) return true
  if (magic === 0xcafebabe) return data.readUInt32BE(4) < 45
  if (data.readUInt16BE(0) === 0x4d5a && data.length >= 0x40) {
    const header = data.readUInt32LE(0x3c)
    return header + 4 <= data.length && data.toString('latin1', header, header + 4) === 'PE\0\0'
  }
  return false
}

// An odd number of backslashes at the end: the shell drops the last one and the line end, joining the next line.
function continues(line) {
  let count = 0
  for (let at = line.length - 1; at >= 0 && line[at] === '\\'; at--) count++
  return count % 2 === 1
}

// Each run of lines the shell reads as one command: its first and last line, and the joined text.
function* commands(lines) {
  for (let index = 0; index < lines.length; index++) {
    const start = index
    const parts = []
    while (continues(lines[index]) && index + 1 < lines.length) parts.push(lines[index++].slice(0, -1))
    parts.push(lines[index])
    yield { start, end: index, text: parts.join('') }
  }
}

const matches = (patterns, text) => patterns.some(pattern => pattern.test(text))

function* textFindings(path, lines, fullText, unsettled) {
  for (const { start, end, text } of commands(lines)) {
    for (let index = start; index <= end; index++) {
      if (hasInvisible(lines[index])) yield { rule: 'hidden-text', index, text: lines[index] }
    }
    for (const [rule, patterns] of LINE_RULES) {
      if (matches(patterns, text)) {
        yield { rule, index: start, text }
      } else if (end > start) {
        // A Markdown hard break also ends in a backslash, and joining can glue two words: a line that matches
        // alone is still found.
        for (let index = start; index <= end; index++) {
          if (matches(patterns, lines[index])) yield { rule, index, text: lines[index] }
        }
      }
    }
  }
  if (MARKDOWN.test(path)) {
    const fences = layout(lines, unsettled)
    for (const comment of htmlComments(lines, fences)) yield { rule: 'hidden-text', ...comment }
    for (const definition of commentDefinitions(lines, fences)) yield { rule: 'hidden-text', ...definition }
  }
  if (path.split('/').pop() === 'package.json') yield* installHooks(lines, fullText)
}

export function scan(folder) {
  const found = new Map()
  for (const path of filesIn(folder)) {
    const data = readFileSync(join(folder, path))
    if (isProgram(data)) {
      const id = `binary-program ${path} ${hashOf(data)}`
      found.set(id, { id, rule: 'binary-program', where: `${path}:1`, text: 'a compiled program' })
      continue
    }
    if (data.includes(0)) {
      const id = `binary-file ${path} ${hashOf(data)}`
      found.set(id, { id, rule: 'binary-file', where: `${path}:1`, text: 'a file with a NUL byte, not read as text' })
      continue
    }
    const decoded = data.toString('utf8')
    const text = decoded.replace(/^\ufeff/, '')
    // A CR before a line feed ends a line; one with no line feed after it, at the end of the file, is hidden text.
    const lines = text.split('\n').map((line, index, all) => (index < all.length - 1 ? line.replace(/\r$/, '') : line))
    // A BOM anywhere, or a CR that no line feed follows: a renderer reads this file's lines unlike the scan.
    const unsettled = /\ufeff|\r(?!\n)/.test(decoded)
    for (const { rule, index, text: shown } of textFindings(path, lines, text, unsettled)) {
      const id = `${rule} ${path} ${hashOf(shown)}`
      if (!found.has(id)) found.set(id, { id, rule, where: `${path}:${index + 1}`, text: shown })
    }
  }
  return [...found.values()]
}
