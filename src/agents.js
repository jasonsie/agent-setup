import { join, resolve } from 'node:path'
import { APPS } from './apps.js'
import { backupPathFor, fingerprint, linkAbove, look } from './files.js'
import { editKeys, holds, readKeys } from './settings.js'

const NEW_FILE_MODE = 0o600

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

// Sets what the default lists, and gives back what this tool set earlier and the default no longer lists.
function planKeys({ live, wanted, claimed, path }) {
  const result = { edits: [], left: [], keys: {}, was: {} }
  const claimedWas = claimed.was ?? {}
  for (const [key, value] of Object.entries(wanted)) {
    const isClaimed = Object.hasOwn(claimed.keys, key)
    const present = Object.hasOwn(live, key)
    if (present && holds(live[key], value)) {
      if (isClaimed) result.keys[key] = value
    } else {
      const next = isObject(value) && isObject(live[key]) ? { ...live[key], ...value } : value
      result.edits.push({ at: [key], value: next })
      result.keys[key] = value
    }
    if (result.keys[key] === undefined) continue
    if (isClaimed && Object.hasOwn(claimedWas, key)) result.was[key] = claimedWas[key]
    else if (!isClaimed && present) result.was[key] = live[key]
  }
  for (const [key, mine] of Object.entries(claimed.keys)) {
    if (Object.hasOwn(wanted, key) || !Object.hasOwn(live, key)) continue
    if (!holds(live[key], mine)) {
      result.left.push({ path, why: `${key}: changed since agent-setup set it; left as it is` })
    } else if (Object.hasOwn(claimedWas, key)) {
      result.edits.push({ at: [key], value: claimedWas[key] })
    } else {
      result.edits.push({ at: [key], remove: true })
    }
  }
  return result
}

function settingsSection(id, app, path, wanted, state) {
  return {
    id,
    plan(live) {
      const claimed = state.settings[id] ?? { keys: {} }
      const { edits, left, keys, was } = planKeys({ live, wanted: wanted?.settings?.[id] ?? {}, claimed, path })
      const entry = Object.keys(keys).length
        ? { path: app.settings.path, format: app.settings.format, keys, ...(Object.keys(was).length && { was }) }
        : undefined
      return { id, edits, left, warnings: [], settings: entry }
    },
    carry(next) {
      if (state.settings[id]) next.settings[id] = state.settings[id]
    },
  }
}

// Every agent's file, with the sections that read and edit it. Codex has one file for both.
function collectFiles({ wanted, home, state }) {
  const files = new Map()
  for (const [id, app] of Object.entries(APPS)) {
    const path = join(home, app.settings.path)
    if (!files.has(path)) files.set(path, { format: app.settings.format, sections: [] })
    files.get(path).sections.push(settingsSection(id, app, path, wanted, state))
  }
  return files
}

function planFile(path, { format, sections }, { home, backups }, part, next) {
  const carryAll = (why) => {
    part.left.push({ path, why })
    for (const section of sections) section.carry(next)
  }
  try {
    const linked = linkAbove(home, path)
    if (linked) return carryAll(linked)
    const here = look(path)
    if (here.kind === 'link') return carryAll(`a link is there (to ${here.target})`)
    if (!['absent', 'file'].includes(here.kind)) return carryAll(`a ${here.kind === 'dir' ? 'folder' : here.kind} is there, not a file`)
    const text = here.kind === 'file' ? here.data.toString('utf8') : ''
    const live = readKeys(text, format)
    const planned = sections.map((section) => section.plan(live))
    const edits = planned.flatMap((one) => one.edits)
    const written = edits.length ? editKeys(text, format, edits) : text
    for (const one of planned) {
      part.left.push(...one.left)
      part.warnings.push(...one.warnings)
      if (one.settings) Object.assign(next.settings, { [one.id]: one.settings })
    }
    if (written !== text) {
      part.changes.push({
        do: 'write', path, why: 'settings', asks: false,
        ...(here.kind === 'file' && { backup: backupPathFor(backups, home, path) }),
        seen: fingerprint(here), data: Buffer.from(written), mode: here.kind === 'file' ? here.mode : NEW_FILE_MODE,
      })
    }
  } catch (error) {
    carryAll(error.message)
  }
}

function folderWarnings(home, env) {
  const warnings = []
  for (const app of Object.values(APPS)) {
    const value = app.folder && env[app.folder.variable]
    if (value && resolve(value) !== join(home, app.folder.path)) {
      warnings.push(`${app.folder.variable} is ${value}, but agent-setup wrote under ~/${app.folder.path}`)
    }
  }
  return warnings
}

export function planAgents({ wanted, home, state, env, backups }) {
  const part = { changes: [], left: [], warnings: folderWarnings(home, env), state: { settings: {}, mcp: {} } }
  for (const [path, file] of collectFiles({ wanted, home, state })) {
    planFile(path, file, { home, backups }, part, part.state)
  }
  return part
}
