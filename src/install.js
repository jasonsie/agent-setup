import { cpSync, lstatSync, readFileSync, readlinkSync, rmdirSync, symlinkSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { linkAbove, look, makeFolders, removeAny, replaceLink, writeFileAtomic } from './files.js'

const SHARE = '.local/share/agent-setup'
const BIN_FOLDER = '.local/bin'
const STATE_FOLDER = '.local/state/agent-setup'
const STATE_MODE = 0o600
const COPY_NAME = /^[0-9A-Za-z][0-9A-Za-z.+-]*-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ(?:-\d+)?$/

export const paths = (home) => ({
  share: join(home, SHARE),
  current: join(home, SHARE, 'current'),
  binFolder: join(home, BIN_FOLDER),
  bin: join(home, BIN_FOLDER, 'agent-setup'),
  binTarget: join(home, SHARE, 'current/bin/agent-setup.js'),
  stateFolder: join(home, STATE_FOLDER),
  state: join(home, STATE_FOLDER, 'state.json'),
  backups: join(home, STATE_FOLDER, 'backups'),
})

// A link on the way to what this tool writes means nothing is written; the link is named.
export function linkOnOurPaths(home) {
  const where = paths(home)
  for (const path of [where.current, where.bin, where.state, join(where.backups, 'x')]) {
    const why = linkAbove(home, path)
    if (why) return why
  }
  return null
}

const lstatOrNull = (path) => {
  try {
    return lstatSync(path)
  } catch {
    return null
  }
}

// Safe in a file name, such as 2026-12-17T10-30-00Z.
export const stamp = (now = new Date()) => now.toISOString().replace(/\.\d+Z$/, 'Z').replaceAll(':', '-')

// A name that is not taken in `folder`, so a backup or a copy never lands on something that is there.
export function freeName(folder, name) {
  for (let count = 1; ; count++) {
    const candidate = count === 1 ? name : `${name}-${count}`
    if (!lstatOrNull(join(folder, candidate))) return candidate
  }
}

export function readState(home) {
  let text
  try {
    text = readFileSync(paths(home).state, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  }
  const state = JSON.parse(text)
  if (typeof state !== 'object' || state === null || Array.isArray(state)) throw new Error('state.json is not an object')
  return state
}

export function saveState(home, state) {
  const where = paths(home)
  makeFolders(home, where.stateFolder)
  writeFileAtomic(where.state, JSON.stringify(state, null, 2) + '\n', STATE_MODE)
}

const ours = (seen, home) => seen.kind === 'link' && seen.target === paths(home).binTarget

// The name of the next copy of this tool: a free one, so nothing on the device is replaced.
export const copyName = (home, version, now = new Date()) => freeName(paths(home).share, `${version}-${stamp(now)}`)

// Copies the running tool to its own folder on the device and switches `current` to it in one rename.
// undo() puts everything back; done() deletes the copy that was current before.
export function installSelf({ root, home, version, now = new Date(), name = copyName(home, version, now) }) {
  const where = paths(home)
  const why = linkOnOurPaths(home)
  if (why) throw new Error(`${why}, so nothing is written`)
  const earlier = lstatOrNull(where.current)
  if (earlier && !earlier.isSymbolicLink()) throw new Error(`${where.current} is not a link`)
  const previous = earlier ? readlinkSync(where.current) : undefined // kept whole, so undo restores exactly it
  const created = [...makeFolders(home, where.share), ...makeFolders(home, where.binFolder)]
  const folder = join(where.share, name)
  const left = []
  let madeBin = false
  try {
    cpSync(root, folder, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, filter: (from) => basename(from) !== '.git' })
    replaceLink(where.current, name)
    const seen = look(where.bin)
    if (seen.kind === 'absent') {
      symlinkSync(where.binTarget, where.bin)
      madeBin = true
    } else if (!ours(seen, home)) {
      left.push({ path: where.bin, why: 'something that is not ours is there, so the agent-setup command is not installed' })
    }
  } catch (error) {
    undo()
    throw error
  }

  function undo() {
    if (previous) replaceLink(where.current, previous)
    else if (lstatOrNull(where.current)) removeAny(where.current)
    removeAny(folder)
    if (madeBin) removeAny(where.bin)
    for (const made of created.reverse()) {
      try {
        rmdirSync(made)
      } catch {
        // not empty: something else put a file there
      }
    }
  }

  function done() {
    // Only a copy this tool made goes: a direct child named <version>-<time>, never what a hand-made link points at.
    if (!previous) return
    const old = resolve(where.share, previous)
    if (dirname(old) === where.share && old !== folder && COPY_NAME.test(basename(old))) removeAny(old)
  }

  return { folder, left, undo, done }
}

// What `remove` takes off after the plan has given the files back: our copy, our command, our state. Backups stay.
export function removeSelf(home) {
  const where = paths(home)
  removeAny(where.share)
  if (ours(look(where.bin), home)) removeAny(where.bin)
  removeAny(where.state)
}
