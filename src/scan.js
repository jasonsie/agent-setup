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

function* textFindings(path, lines, fullText) {
  for (const [index, line] of lines.entries()) {
    for (const [rule, patterns] of LINE_RULES) {
      if (patterns.some(pattern => pattern.test(line))) yield { rule, index, line }
    }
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
    if (data.includes(0)) continue
    const text = data.toString('utf8')
    const lines = text.split('\n').map(line => line.replace(/\r$/, ''))
    for (const { rule, index, line } of textFindings(path, lines, text)) {
      const id = `${rule} ${path} ${hashOf(line)}`
      if (!found.has(id)) found.set(id, { id, rule, where: `${path}:${index + 1}`, text: line })
    }
  }
  return [...found.values()]
}
