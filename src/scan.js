import { readdirSync, readFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

// A shell, also given by path or started through env, with sudo before it.
const SHELL = String.raw`(?:sudo\s+)?(?:(?:\S*\/)?env\s+(?:-\S+\s+)*)?(?:\S*\/)?(?:ba|z|da)?sh\b`
const HOME_TARGET = String.raw`["']?(?:\/|~|\$HOME|\$\{HOME\})\/?\*?["']?(?=\s|$|[;&|)])`

const LINE_RULES = [
  ['download-run', [
    new RegExp(String.raw`\b(?:curl|wget)\b[^\n|]*\|\s*${SHELL}`),
    new RegExp(String.raw`\b(?:eval|(?:ba|z)?sh\s+-c)\s+["']?\$\((?:curl|wget)\b`),
    new RegExp(String.raw`base64\s+(?:-d|--decode)\b[^\n|]*\|\s*${SHELL}`),
  ]],
  ['secrets-path', [/\.ssh\/|\.aws\/credentials|\.netrc\b|\.npmrc\b|\.gnupg\b|\bkeychains?\b/i]],
  ['sends-data', [
    /\bcurl\b[^\n]*\s(?:-d|--data(?:-[a-z]+)?|-F|--form(?:-string)?|-T|--upload-file|--json)(?=[\s='"@]|$)/,
    /\bnc\s+-/,
  ]],
  ['deletes-home', [
    new RegExp(String.raw`\brm\s+(?:-\S*\s+)*?(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\s+(?:-\S*\s+)*${HOME_TARGET}`),
  ]],
  ['skips-safety', [/--dangerously[\w-]*|--no-verify\b|bypassPermissions|--yolo\b/]],
]
const INSTALL_HOOKS = ['preinstall', 'install', 'postinstall']
// Zero-width and bidirectional controls: text a person cannot see that can change what a model or a shell reads.
// Also what a terminal obeys or a model reads without showing it: tag characters, C0 and C1 controls but tab and
// line feed, DEL, and a carriage return that no line feed follows (a CRLF end is cut before the scan).
const INVISIBLE = /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{E0000}-\u{E007F}\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu
const JOINER = '\u200d'
const VARIATION_SELECTOR = '\ufe0f'

const hashOf = data => createHash('sha256').update(data).digest('hex').slice(0, 12)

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

function inEmoji(line, at) {
  if (line[at] !== JOINER || at === 0 || at + 1 === line.length) return false
  const beforeStart = /[\udc00-\udfff]/.test(line[at - 1]) && at > 1 ? at - 2 : at - 1
  const before = String.fromCodePoint(line.codePointAt(beforeStart))
  const after = String.fromCodePoint(line.codePointAt(at + 1))
  return /\p{So}/u.test(after) && (before === VARIATION_SELECTOR || /[\p{So}\p{Sk}]/u.test(before))
}

const hasInvisible = line => [...line.matchAll(INVISIBLE)].some(found => !inEmoji(line, found.index))

const RAW_TEXT_BLOCK = /^ {0,3}<(pre|script|style|textarea)(?=[\s>]|$)/i
const HTML_BLOCK = /^ {0,3}<[A-Za-z/!?]/

// What each line is, read in order in one of three states: fenced code, an HTML block, or text. A fence is a run of
// 3 or more backticks or tildes (a backtick fence's info string holds no backtick) closed by the same character at
// least as long; an opener may follow a list marker or quote mark, and a closer is read loosely, so a fence ends
// early rather than late. An HTML block starts at a line beginning `<` and a letter, `/`, `!` or `?`, and ends at the
// next blank line, or for pre, script, style and textarea at their closing tag. Inside a fence an HTML-looking line is
// code; inside an HTML block a fence-looking line is HTML.
function blockKinds(lines) {
  const kinds = []
  let fence = null
  let html = null
  for (const line of lines) {
    if (fence) {
      kinds.push('fence')
      if (fence.closes.test(line)) fence = null
    } else if (html) {
      const closed = html.raw ? new RegExp(`</${html.raw}[\\s>]|</${html.raw}$`, 'i').test(line) : line.trim() === ''
      kinds.push(html.raw || !closed ? 'html' : 'text')
      if (closed) html = null
    } else {
      const opener = /^(?: {0,3}|[ \t>]*(?:[-+*]|\d{1,9}[.)])[ \t]+|[ \t]*>[ \t]*)(?:(`{3,})[^`]*$|(~{3,}))/.exec(line)
      const marks = opener && (opener[1] ?? opener[2])
      if (marks) {
        kinds.push('fence')
        fence = { closes: new RegExp(`^[ \\t>]*${marks[0]}{${marks.length},}[ \\t]*$`) }
      } else if (HTML_BLOCK.test(line)) {
        kinds.push('html')
        const raw = RAW_TEXT_BLOCK.exec(line)?.[1].toLowerCase()
        html = { raw }
        if (raw && new RegExp(`</${raw}[\\s>]|</${raw}$`, 'i').test(line)) html = null
        else if (!raw) html = {}
      } else {
        kinds.push('text')
      }
    }
  }
  return kinds
}

// Code spans of one line, left to right: a run of backticks that an odd run of backslashes does not escape opens a
// span that the next run of as many closes. Returns [start, end) pairs.
function codeSpans(line) {
  const spans = []
  for (let i = 0; i < line.length;) {
    if (line[i] === '\\') i += 2
    else if (line[i] !== '`') i++
    else {
      let run = i
      while (line[run] === '`') run++
      let close = -1
      for (let j = run; j < line.length && close === -1;) {
        let next = j
        while (line[next] === '`') next++
        if (next === j) j++
        else if (next - j === run - i) close = j
        else j = next
      }
      if (close === -1) i = run
      else {
        spans.push([i, close + run - i])
        i = close + run - i
      }
    }
  }
  return spans
}

// Whether the comment from `at` to `end` is plain inline code and nothing a reader would see as markup: all of it
// inside one code span, the paragraph not an HTML block, and no other `<` on the line to start a tag or autolink.
function isInlineCode(line, at, end, paragraphIsHtml) {
  if (paragraphIsHtml) return false
  const spans = codeSpans(line)
  if (!spans.some(([from, to]) => from < at && end + 3 < to)) return false
  const outside = [...spans].reverse().reduce((text, [from, to]) => text.slice(0, from) + text.slice(to), line)
  return !outside.includes('<')
}

// HTML comments that are not code: GitHub hides them, the agent reads them. Each is reported at the line that opens
// it, with the lines it spans as its text; a comment still open when a fence starts ends there. Doubt flags.
function* htmlComments(lines) {
  const kinds = blockKinds(lines)
  let openFrom = null
  const paragraphIsHtml = index => {
    let first = index
    while (first > 0 && lines[first - 1].trim() !== '' && kinds[first - 1] !== 'fence') first--
    return kinds[index] === 'html' || lines[first].trimStart().startsWith('<')
  }
  for (const [index, line] of lines.entries()) {
    if (kinds[index] === 'fence') {
      if (openFrom !== null) yield { index: openFrom, text: lines.slice(openFrom, index).join('\n') }
      openFrom = null
      continue
    }
    let rest = line
    if (openFrom !== null) {
      const end = line.indexOf('-->')
      if (end === -1) continue
      yield { index: openFrom, text: lines.slice(openFrom, index + 1).join('\n') }
      openFrom = null
      rest = line.slice(end + 3)
    }
    let from = 0
    let reported = false
    for (;;) {
      const at = rest.indexOf('<!--', from)
      if (at === -1) break
      const end = rest.indexOf('-->', at + 4)
      if (end !== -1 && isInlineCode(rest, at, end, paragraphIsHtml(index))) {
        from = end + 3
        continue
      }
      if (end === -1) {
        openFrom = index
        break
      }
      if (!reported) yield { index, text: line }
      reported = true
      from = end + 3
    }
  }
  if (openFrom !== null) yield { index: openFrom, text: lines.slice(openFrom).join('\n') }
}

const ESCAPED = new RegExp(INVISIBLE.source, 'gu')

// For anything shown to the owner: control and invisible characters as escapes, but newline and tab.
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

function* textFindings(path, lines, fullText) {
  for (const [index, line] of lines.entries()) {
    if (hasInvisible(line)) yield { rule: 'hidden-text', index, text: line }
    for (const [rule, patterns] of LINE_RULES) {
      if (patterns.some(pattern => pattern.test(line))) yield { rule, index, text: line }
    }
  }
  if (/\.md$/i.test(path)) {
    for (const comment of htmlComments(lines)) yield { rule: 'hidden-text', ...comment }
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
    const text = data.toString('utf8').replace(/^\ufeff/, '')
    // A CR before a line feed ends a line; one with no line feed after it, at the end of the file, is hidden text.
    const lines = text.split('\n').map((line, index, all) => (index < all.length - 1 ? line.replace(/\r$/, '') : line))
    for (const { rule, index, text: shown } of textFindings(path, lines, text)) {
      const id = `${rule} ${path} ${hashOf(shown)}`
      if (!found.has(id)) found.set(id, { id, rule, where: `${path}:${index + 1}`, text: shown })
    }
  }
  return [...found.values()]
}
