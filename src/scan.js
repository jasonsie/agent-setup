import { readdirSync, readFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const SHELL = String.raw`(?:sudo\s+)?(?:ba|z|da)?sh\b`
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
const INVISIBLE = /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g
const JOINER = '\u200d'
const VARIATION_SELECTOR = '\ufe0f'
const INLINE_CODE = /(?<!`)(`+)(?!`).+?(?<!`)\1(?!`)/g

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

function installHookLine(lines, text) {
  let hooks
  try {
    hooks = Object.keys(JSON.parse(text).scripts ?? {}).filter(name => INSTALL_HOOKS.includes(name))
  } catch {
    hooks = INSTALL_HOOKS
  }
  const line = lines.findIndex(candidate => hooks.some(hook => candidate.includes(`"${hook}"`)))
  return hooks.length > 0 && line !== -1 ? line : -1
}

function inEmoji(line, at) {
  if (line[at] !== JOINER || at === 0 || at + 1 === line.length) return false
  const beforeStart = /[\udc00-\udfff]/.test(line[at - 1]) && at > 1 ? at - 2 : at - 1
  const before = String.fromCodePoint(line.codePointAt(beforeStart))
  const after = String.fromCodePoint(line.codePointAt(at + 1))
  return /\p{So}/u.test(after) && (before === VARIATION_SELECTOR || /[\p{So}\p{Sk}]/u.test(before))
}

const hasInvisible = line => [...line.matchAll(INVISIBLE)].some(found => !inEmoji(line, found.index))

// Lines that open an HTML comment outside fenced and inline code; GitHub hides these, the agent reads them.
function* htmlCommentLines(lines) {
  let fence = null
  let inComment = false
  for (const [index, line] of lines.entries()) {
    if (inComment) {
      inComment = !line.includes('-->')
    } else if (fence) {
      if (fence.closes.test(line)) fence = null
    } else if (/^ {0,3}(`{3,}|~{3,})/.test(line)) {
      const [, marks] = /^ {0,3}(`{3,}|~{3,})/.exec(line)
      fence = { closes: new RegExp(`^ {0,3}${marks[0]}{${marks.length},}\\s*$`) }
    } else {
      const plain = line.replace(INLINE_CODE, '')
      const at = plain.indexOf('<!--')
      if (at === -1) continue
      yield index
      inComment = !plain.includes('-->', at + 4)
    }
  }
}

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
    if (hasInvisible(line)) yield { rule: 'hidden-text', index, line }
    for (const [rule, patterns] of LINE_RULES) {
      if (patterns.some(pattern => pattern.test(line))) yield { rule, index, line }
    }
  }
  if (/\.md$/i.test(path)) {
    for (const index of htmlCommentLines(lines)) yield { rule: 'hidden-text', index, line: lines[index] }
  }
  if (path.split('/').pop() === 'package.json') {
    const index = installHookLine(lines, fullText)
    if (index !== -1) yield { rule: 'install-script', index, line: lines[index] }
  }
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
    if (data.includes(0)) continue
    const text = data.toString('utf8').replace(/^\ufeff/, '')
    const lines = text.split('\n').map(line => line.replace(/\r$/, ''))
    for (const { rule, index, line } of textFindings(path, lines, text)) {
      const id = `${rule} ${path} ${hashOf(line)}`
      if (!found.has(id)) found.set(id, { id, rule, where: `${path}:${index + 1}`, text: line })
    }
  }
  return [...found.values()]
}
