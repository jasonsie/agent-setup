import { isDeepStrictEqual } from 'node:util'
import { parse as parseToml } from '../vendor/smol-toml/dist/index.js'

export class Unreadable extends Error {
  name = 'Unreadable'
}

const BARE_KEY = /^[A-Za-z0-9_-]+$/
const KEY_SEGMENT = String.raw`(?:[A-Za-z0-9_-]+|"(?:[^"\\\n]|\\.)*"|'[^'\n]*')`
const TABLE_HEADER = new RegExp(String.raw`^\s*\[\[?\s*${KEY_SEGMENT}(?:\s*\.\s*${KEY_SEGMENT})*\s*\]\]?\s*(#.*)?$`)

const oneLine = (message) => message.split('\n')[0]
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const keyName = (at) => at.join('.')

function isPlainObject(value) {
  if (typeof value !== 'object' || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === null || prototype === Object.prototype
}

export function readKeys(text, format) {
  if (format === 'json') return parseJsonObject(text)
  if (format === 'toml') return parseTomlText(text)
  throw new Unreadable(`unknown settings format: ${format}`)
}

export function editKeys(text, format, edits) {
  for (const { at } of edits) checkPath(at)
  if (format === 'json') return editJson(text, edits)
  if (format === 'toml') return editToml(text, edits)
  throw new Unreadable(`unknown settings format: ${format}`)
}

export function holds(live, wanted) {
  if (isPlainObject(wanted)) {
    return isPlainObject(live) && Object.entries(wanted).every(([key, value]) => Object.hasOwn(live, key) && holds(live[key], value))
  }
  return isDeepStrictEqual(live, wanted)
}

function checkPath(at) {
  const valid = Array.isArray(at) && at.length > 0 && at.every((key) => typeof key === 'string' && key !== '' && key !== '__proto__')
  if (!valid) throw new Unreadable(`not a key path: ${JSON.stringify(at)}`)
}

function parseJsonObject(text) {
  if (text.trim() === '') return {}
  let data
  try {
    data = JSON.parse(text)
  } catch (error) {
    throw new Unreadable(`not valid JSON, comments included: ${oneLine(error.message)}`)
  }
  if (!isPlainObject(data)) throw new Unreadable('JSON settings must be an object')
  return data
}

function parseTomlText(text) {
  try {
    return parseToml(text)
  } catch (error) {
    throw new Unreadable(`not valid TOML: ${oneLine(error.message)}`)
  }
}

function setIn(root, at, value) {
  let node = root
  at.slice(0, -1).forEach((key, depth) => {
    if (!Object.hasOwn(node, key)) node[key] = {}
    if (!isPlainObject(node[key])) {
      throw new Unreadable(`cannot set ${keyName(at)}: ${keyName(at.slice(0, depth + 1))} is not a table`)
    }
    node = node[key]
  })
  node[at.at(-1)] = value
}

function deleteIn(root, at) {
  let node = root
  for (const key of at.slice(0, -1)) {
    if (!Object.hasOwn(node, key) || !isPlainObject(node[key])) return
    node = node[key]
  }
  delete node[at.at(-1)]
}

// A removed TOML table leaves no empty parent in the text, so compare the data the same way.
function pruneEmptyParents(root, at) {
  const chain = [root]
  for (const key of at.slice(0, -1)) {
    const next = chain.at(-1)[key]
    if (!isPlainObject(next)) return
    chain.push(next)
  }
  for (let depth = chain.length - 1; depth > 0 && Object.keys(chain[depth]).length === 0; depth -= 1) {
    delete chain[depth - 1][at[depth - 1]]
  }
}

function applyToData(data, edits) {
  for (const edit of edits) {
    if (edit.remove) deleteIn(data, edit.at)
    else setIn(data, edit.at, edit.value)
  }
}

function editJson(text, edits) {
  const data = parseJsonObject(text)
  applyToData(data, edits)
  return JSON.stringify(data, null, 2) + '\n'
}

function sameData(a, b) {
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = Object.keys(a)
    return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameData(a[key], b[key]))
  }
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => sameData(item, b[i]))
  return isDeepStrictEqual(a, b)
}

function editToml(text, edits) {
  const expected = parseTomlText(text)
  let lines = text === '' ? [] : text.split(/(?<=\n)/)
  for (const edit of edits) {
    if (edit.remove) lines = removeAt(lines, edit.at)
    else if (isPlainObject(edit.value)) lines = setTable(lines, edit.at, edit.value)
    else lines = setKey(lines, edit.at.slice(0, -1), edit.at.at(-1), edit.value)
  }
  applyToData(expected, edits)

  const names = edits.map(({ at }) => keyName(at)).join(', ')
  const result = lines.join('')
  let actual
  try {
    actual = parseToml(result)
  } catch {
    throw new Unreadable(`cannot edit ${names}: the edit would break the file, a value may span lines`)
  }
  for (const edit of edits) {
    if (!edit.remove) continue
    pruneEmptyParents(expected, edit.at)
    pruneEmptyParents(actual, edit.at)
  }
  if (!sameData(actual, expected)) {
    throw new Unreadable(`cannot edit ${names}: the file would not hold what was asked`)
  }
  return result
}

function quoteString(value) {
  return JSON.stringify(value).replace(/\x7f/g, '\\u007f')
}

function tomlValue(value, name) {
  if (typeof value === 'string') return quoteString(value)
  if (typeof value === 'boolean' || Number.isSafeInteger(value)) return String(value)
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) return `[${value.map(quoteString).join(', ')}]`
  throw new Unreadable(`cannot write ${name} as TOML: only a string, boolean, integer, array of strings or table of those`)
}

function tomlKey(key, name) {
  if (!BARE_KEY.test(key)) throw new Unreadable(`cannot write ${name} as TOML: ${JSON.stringify(key)} is not a plain key`)
  return key
}

// For each line: does it start inside a multi-line string? Such lines are string text, not keys or headers.
function startsInsideString(lines) {
  let open = null
  return lines.map((line) => {
    const startsInside = open !== null
    for (let i = 0; i < line.length; ) {
      if (open) {
        if (open === '"""' && line[i] === '\\') i += 2
        else if (line.startsWith(open, i)) { open = null; i += 3 }
        else i += 1
      } else if (line[i] === '#') break
      else if (line.startsWith('"""', i) || line.startsWith("'''", i)) { open = line.slice(i, i + 3); i += 3 }
      else if (line[i] === '"' || line[i] === "'") i = endOfSingleLineString(line, i)
      else i += 1
    }
    return startsInside
  })
}

function endOfSingleLineString(line, start) {
  const quote = line[start]
  let i = start + 1
  while (i < line.length && line[i] !== quote) i += quote === '"' && line[i] === '\\' ? 2 : 1
  return i + 1
}

// Lines [start, end) of `table`'s own keys; '' is the keys before the first table. Null when the table is absent.
function sectionOf(lines, inside, table) {
  let start = 0
  if (table !== '') {
    const header = new RegExp(`^\\s*\\[\\s*${table.split('.').map(escapeRegExp).join('\\s*\\.\\s*')}\\s*\\]\\s*(#.*)?$`)
    const headerIndex = lines.findIndex((line, i) => !inside[i] && header.test(line.trimEnd()))
    if (headerIndex < 0) return null
    start = headerIndex + 1
  }
  let end = start
  while (end < lines.length && (inside[end] || !TABLE_HEADER.test(lines[end].trimEnd()))) end += 1
  return { start, end }
}

function findKeyLine(lines, inside, section, leaf) {
  const assignment = new RegExp(`^\\s*${escapeRegExp(leaf)}\\s*=`)
  for (let i = section.start; i < section.end; i += 1) {
    if (!inside[i] && assignment.test(lines[i])) return i
  }
  return -1
}

function endWithNewline(lines) {
  if (lines.length > 0 && !lines.at(-1).endsWith('\n')) lines[lines.length - 1] += '\n'
}

function appendTable(lines, table, bodyLines) {
  const result = [...lines]
  endWithNewline(result)
  if (result.length > 0) result.push('\n')
  return [...result, `[${table}]\n`, ...bodyLines]
}

function insertionPoint(lines, inside, section, table) {
  let lastContent = -1
  let lastNonBlank = -1
  for (let i = section.start; i < section.end; i += 1) {
    const text = lines[i].trim()
    if (text !== '') lastNonBlank = i
    if (inside[i] || (text !== '' && !text.startsWith('#'))) lastContent = i
  }
  if (lastContent >= 0) return lastContent + 1
  if (table !== '') return section.start
  return lastNonBlank + 1
}

function setKey(lines, tablePath, leaf, value) {
  const name = keyName([...tablePath, leaf])
  const table = tablePath.map((key) => tomlKey(key, name)).join('.')
  const line = `${tomlKey(leaf, name)} = ${tomlValue(value, name)}\n`
  const inside = startsInsideString(lines)
  const section = sectionOf(lines, inside, table)
  if (!section) return appendTable(lines, table, [line])

  const result = [...lines]
  const existing = findKeyLine(lines, inside, section, leaf)
  if (existing >= 0) {
    result[existing] = line
    return result
  }
  const at = insertionPoint(lines, inside, section, table)
  if (at > 0 && !result[at - 1].endsWith('\n')) result[at - 1] += '\n'
  result.splice(at, 0, line)
  return result
}

function setTable(lines, at, entries) {
  const name = keyName(at)
  const table = at.map((key) => tomlKey(key, name)).join('.')
  const body = Object.entries(entries).map(([key, value]) => {
    if (isPlainObject(value)) throw new Unreadable(`cannot write ${name}.${key} as TOML: tables nest only one level here`)
    return `${tomlKey(key, name)} = ${tomlValue(value, `${name}.${key}`)}\n`
  })
  return appendTable(withoutTable(lines, table), table, body)
}

function withoutTable(lines, table) {
  const inside = startsInsideString(lines)
  const section = sectionOf(lines, inside, table)
  if (!section) return lines
  // The range ends after the table's last content line and the blanks after it; comments there belong to the next table.
  let end = section.start
  for (let i = section.start; i < section.end; i += 1) {
    const text = lines[i].trim()
    if (inside[i] || (text !== '' && !text.startsWith('#'))) end = i + 1
  }
  while (end < section.end && lines[end].trim() === '') end += 1
  let from = section.start - 1
  // The blank line that separated the table from what precedes it goes too, when nothing follows.
  if (end === lines.length && from > 0 && lines[from - 1].trim() === '') from -= 1
  return [...lines.slice(0, from), ...lines.slice(end)]
}

function removeAt(lines, at) {
  const table = at.slice(0, -1).join('.')
  const leaf = at.at(-1)
  const inside = startsInsideString(lines)
  const section = sectionOf(lines, inside, table)
  const index = section ? findKeyLine(lines, inside, section, leaf) : -1
  if (index >= 0) return lines.filter((_, i) => i !== index)
  return withoutTable(lines, at.join('.'))
}
