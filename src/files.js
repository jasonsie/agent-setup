import { createHash, randomBytes } from 'node:crypto'
import {
  chmodSync, cpSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync,
  renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'

export const sha256 = (data) => createHash('sha256').update(data).digest('hex')

function lstatOrNull(path) {
  try {
    return lstatSync(path)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

// What is at a path, without following a link.
export function look(path) {
  const stat = lstatOrNull(path)
  if (!stat) return { kind: 'absent' }
  if (stat.isSymbolicLink()) return { kind: 'link', target: readlinkSync(path) }
  if (stat.isDirectory()) return { kind: 'dir' }
  if (!stat.isFile()) return { kind: 'other' }
  const data = readFileSync(path)
  return { kind: 'file', hash: sha256(data), size: data.length, mode: stat.mode & 0o777, data }
}

export function fingerprint(seen) {
  if (seen.kind === 'file') return `file:${seen.hash}`
  if (seen.kind === 'link') return `link:${seen.target}`
  return seen.kind
}

// Why a write at `path` would go through a link (or a non-folder) between home and it; null when safe.
export function linkAbove(home, path) {
  let current = home
  for (const part of relative(home, dirname(path)).split(sep).filter(Boolean)) {
    current = join(current, part)
    const stat = lstatOrNull(current)
    if (!stat) return null
    if (stat.isSymbolicLink()) return `${current} is a link`
    if (!stat.isDirectory()) return `${current} is not a folder`
  }
  return null
}

export const backupPathFor = (backups, home, path) => join(backups, relative(home, path))

// Makes missing folders from home down; returns the ones it created, outermost first.
export function makeFolders(home, folder) {
  const created = []
  let current = home
  for (const part of relative(home, folder).split(sep).filter(Boolean)) {
    current = join(current, part)
    if (!lstatOrNull(current)) {
      mkdirSync(current)
      created.push(current)
    }
  }
  return created
}

export function writeFileAtomic(path, data, mode) {
  const temporary = `${path}.${randomBytes(4).toString('hex')}.tmp`
  try {
    writeFileSync(temporary, data, { mode, flag: 'wx' })
    chmodSync(temporary, mode) // the umask may have narrowed it
    renameSync(temporary, path)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

export function replaceLink(path, target) {
  const temporary = `${path}.${randomBytes(4).toString('hex')}.tmp`
  try {
    symlinkSync(target, temporary)
    renameSync(temporary, path)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

// A backup never goes onto something that is there: it may hold the owner's only copy.
function requireFree(to) {
  if (lstatOrNull(to)) throw new Error(`backup ${to} already exists`)
}

export function moveAside(from, to) {
  requireFree(to)
  mkdirSync(dirname(to), { recursive: true })
  try {
    renameSync(from, to)
  } catch (error) {
    if (error.code !== 'EXDEV') throw error
    cpSync(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true })
    rmSync(from, { recursive: true })
  }
}

export function copyAside(from, to) {
  requireFree(to)
  mkdirSync(dirname(to), { recursive: true })
  cpSync(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true })
}

// rmSync with force skips a link whose target is missing, so a link is unlinked by hand.
export function removeAny(path) {
  const stat = lstatOrNull(path)
  if (!stat) return
  if (stat.isDirectory()) rmSync(path, { recursive: true })
  else unlinkSync(path)
}

const IGNORED_FILE = '.DS_Store'
const IGNORED_FOLDER = '__pycache__'

// Running a skill may create .DS_Store files and __pycache__ folders, so they do not count, and copies of a plugin
// leave them out. `entry` is the lstat (or Dirent) of the thing named `name`; a link is never one.
export const isLitter = (name, entry) => (entry.isFile() && name === IGNORED_FILE) || (entry.isDirectory() && name === IGNORED_FOLDER)

export function treeChecksum(folder) {
  const lines = []
  const walk = (directory, prefix) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
      const full = join(directory, entry.name)
      if (entry.isSymbolicLink()) throw new Error(`${full} is a link`)
      if (isLitter(entry.name, entry)) continue
      if (entry.isDirectory()) {
        walk(full, relativePath)
      } else if (entry.isFile()) {
        const runBit = lstatSync(full).mode & 0o111 ? 'x' : '-'
        lines.push(`${relativePath}\0${runBit}\0${sha256(readFileSync(full))}\n`)
      }
    }
  }
  walk(folder, '')
  lines.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return 'sha256-tree:' + sha256(lines.join(''))
}
