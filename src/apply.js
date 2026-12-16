import { rmdirSync, symlinkSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  copyAside, fingerprint, linkAbove, look, makeFolders, moveAside, removeAny, replaceLink, writeFileAtomic,
} from './files.js'

const changedError = (path) => new Error(`${path} changed since the plan`)

// Write, link and remove must say what the plan saw there, and nothing is written through a link.
function verify(change, home) {
  if (!change.path) return undefined
  if (change.seen === undefined) throw new Error(`change for ${change.path} has no seen`)
  const here = look(change.path)
  if (fingerprint(here) !== change.seen || linkAbove(home, change.path)) throw changedError(change.path)
  return here
}

// Puts a path back as it was: a file's bytes, a link's target, or nothing. Folders are only ever moved aside.
function putBack(path, before) {
  if (before.kind === 'file') writeFileAtomic(path, before.data, before.mode)
  else if (before.kind === 'link') replaceLink(path, before.target)
  else if (before.kind === 'absent') removeAny(path)
}

function makeParents(path, { home, undoStack }) {
  const created = makeFolders(home, dirname(path))
  undoStack.push(() => {
    for (const folder of created.reverse()) rmdirSync(folder)
  })
}

// A link goes where the old thing was, so it must move out of the way; a file about to be rewritten is copied.
function saveBackup(change, here, { undoStack }, { move = false } = {}) {
  if (!change.backup || here.kind === 'absent') return
  const backup = change.backup
  if (move || here.kind === 'dir') {
    moveAside(change.path, backup)
    undoStack.push(() => {
      removeAny(change.path)
      moveAside(backup, change.path)
    })
  } else {
    copyAside(change.path, backup)
    undoStack.push(() => removeAny(backup))
  }
}

const actions = {
  write(change, context) {
    const here = verify(change, context.home)
    makeParents(change.path, context)
    saveBackup(change, here, context)
    context.undoStack.push(() => putBack(change.path, here))
    writeFileAtomic(change.path, change.data, change.mode)
  },

  link(change, context) {
    const here = verify(change, context.home)
    if (here.kind === 'absent') makeParents(change.path, context)
    saveBackup(change, here, context, { move: true })
    // A link moved to the backups has left the path empty.
    if (here.kind === 'link' && !change.backup) {
      context.undoStack.push(() => putBack(change.path, here))
      replaceLink(change.path, change.target)
    } else {
      context.undoStack.push(() => removeAny(change.path))
      symlinkSync(change.target, change.path)
    }
  },

  remove(change, context) {
    const here = verify(change, context.home)
    saveBackup(change, here, context)
    context.undoStack.push(() => putBack(change.path, here))
    if (here.kind !== 'absent') unlinkSync(change.path)
    if (change.restore) {
      context.undoStack.push(() => removeAny(change.path))
      copyAside(change.restore, change.path)
    }
  },

  run(change, context) {
    // No fingerprint check: the file a command edits (such as ~/.claude.json) is rewritten by its agent at any time.
    // The command is an outside program the plan cannot check, so when it fails it is skipped, not undone with the rest.
    try {
      context.run(change.argv)
    } catch (error) {
      context.failed.push({ change, error })
      return
    }
    if (change.undo) context.undoStack.push(() => context.run(change.undo))
  },
}

// Does every change in order, and returns the run changes whose command failed, each with its error. If a write,
// link or remove fails, undoes what was done and throws the first error.
export function apply(changes, { home, run }) {
  const undoStack = []
  const failed = []
  const context = { home, run, undoStack, failed }
  try {
    for (const change of changes) actions[change.do](change, context)
  } catch (error) {
    const failures = []
    for (const undo of undoStack.reverse()) {
      try {
        undo()
      } catch (undoError) {
        failures.push(undoError.message)
      }
    }
    if (failures.length) error.message += ` (and could not undo: ${failures.join('; ')})`
    throw error
  }
  return { failed }
}
