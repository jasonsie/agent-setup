import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { APPS } from './apps.js'
import { backupPathFor, fingerprint, linkAbove, look } from './files.js'
import { editKeys, holds, readKeys, Unreadable } from './settings.js'

const NEW_FILE_MODE = 0o600

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

const sameMember = (one, other) => isDeepStrictEqual(one, other)
const has = (list, member) => list.some((item) => sameMember(item, member))

// 'permissions.allow' → { permissions: Set { 'allow' } }: the fields of each key that grow instead of being replaced.
function growingFields(growingLists) {
  const fields = {}
  for (const path of growingLists) {
    const dot = path.indexOf('.')
    if (dot > 0) (fields[path.slice(0, dot)] ??= new Set()).add(path.slice(dot + 1))
  }
  return fields
}

const isGrowing = (grows, field, value) => grows?.has(field) && Array.isArray(value)

// Edits one object key field by field, and says what to claim: a growing list is claimed only as the members this
// tool added. The device's own members stay, and a member that left the default goes only if we added it.
function planObject(key, wanted, live, claimedKey, before, grows) {
  const edits = []
  const left = []
  const mine = {}
  for (const [field, value] of Object.entries(wanted)) {
    const here = live[field]
    if (!isGrowing(grows, field, value)) {
      mine[field] = value
      if (!(Object.hasOwn(live, field) && holds(here, value))) edits.push({ at: [key, field], value })
      continue
    }
    if (!Array.isArray(here)) {
      mine[field] = value
      edits.push({ at: [key, field], value })
      continue
    }
    const earlier = Array.isArray(claimedKey?.[field]) ? claimedKey[field] : []
    const gone = earlier.filter((member) => !has(value, member))
    const kept = here.filter((member) => !has(gone, member))
    const missing = value.filter((member) => !has(kept, member))
    mine[field] = [...earlier.filter((member) => has(value, member) && has(here, member)), ...missing]
    if (kept.length !== here.length || missing.length) edits.push({ at: [key, field], value: [...kept, ...missing] })
  }
  // A field we set that the default no longer lists goes back, as a whole key does.
  for (const [field, was] of Object.entries(isObject(claimedKey) ? claimedKey : {})) {
    if (Object.hasOwn(wanted, field)) continue
    const given = giveBackField(key, field, live, was, before, grows)
    if (given.edit) edits.push(given.edit)
    if (given.changed) left.push(`${key}.${field}`)
  }
  return { edits, mine, left }
}

// Sets what the default lists, and gives back what this tool set earlier and the default no longer lists.
function planKeys({ live, wanted, claimed, path, growingLists = [] }) {
  const result = { edits: [], left: [], keys: {}, was: {} }
  const claimedWas = claimed.was ?? {}
  const growing = growingFields(growingLists)
  for (const [key, value] of Object.entries(wanted)) {
    const isClaimed = Object.hasOwn(claimed.keys, key)
    const present = Object.hasOwn(live, key)
    if (isObject(value) && isObject(live[key])) {
      const beforeKey = isObject(claimedWas[key]) ? claimedWas[key] : {}
      const { edits, mine, left } = planObject(key, value, live[key], claimed.keys[key], beforeKey, growing[key])
      result.edits.push(...edits)
      result.left.push(...left.map((name) => changedSince(path, name)))
      if (edits.length || isClaimed) result.keys[key] = mine
    } else if (present && holds(live[key], value)) {
      if (isClaimed) result.keys[key] = value
    } else {
      result.edits.push({ at: [key], value })
      result.keys[key] = value
    }
    if (result.keys[key] === undefined) continue
    if (isClaimed && Object.hasOwn(claimedWas, key)) result.was[key] = claimedWas[key]
    else if (!isClaimed && present) result.was[key] = live[key]
  }
  for (const [key, mine] of Object.entries(claimed.keys)) {
    if (Object.hasOwn(wanted, key) || !Object.hasOwn(live, key)) continue
    const { edits, left } = giveBack(key, live[key], mine, claimedWas, growing[key])
    result.edits.push(...edits)
    result.left.push(...left.map((name) => changedSince(path, name)))
  }
  return result
}

const changedSince = (path, name) => ({ path, why: `${name}: changed since agent-setup set it; left as it is` })

// What one field we set goes back to. A growing list loses only our members; anything else goes back only if the device
// has not changed it. `changed` means the device did, so the field is left.
function giveBackField(key, field, live, mine, before, grows) {
  if (!Object.hasOwn(live, field)) return {}
  const had = Object.hasOwn(before, field)
  const at = [key, field]
  if (isGrowing(grows, field, mine)) {
    if (!Array.isArray(live[field])) return { changed: true }
    const kept = live[field].filter((member) => !has(mine, member))
    if (kept.length === live[field].length) return {}
    if (had && !Array.isArray(before[field])) return { edit: { at, value: before[field] } }
    if (kept.length === 0 && !had) return { edit: { at, remove: true }, removed: true }
    return { edit: { at, value: kept } }
  }
  if (!holds(live[field], mine)) return { changed: true }
  return had ? { edit: { at, value: before[field] } } : { edit: { at, remove: true }, removed: true }
}

// An object goes back field by field, so fields the device added since stay. Anything else goes back whole, and only
// if untouched. A key we made is taken away once nothing of the device's is left in it.
function giveBack(key, live, mine, claimedWas, grows) {
  const hadIt = Object.hasOwn(claimedWas, key)
  const before = claimedWas[key]
  if (isObject(live) && isObject(mine) && (!hadIt || isObject(before))) {
    const edits = []
    const left = []
    const leftOver = new Set(Object.keys(live))
    for (const [field, value] of Object.entries(mine)) {
      const given = giveBackField(key, field, live, value, hadIt ? before : {}, grows)
      if (given.edit) edits.push(given.edit)
      if (given.removed) leftOver.delete(field)
      if (given.changed) left.push(`${key}.${field}`)
    }
    return !hadIt && leftOver.size === 0 ? { edits: [{ at: [key], remove: true }], left } : { edits, left }
  }
  // `holds` both ways, not isDeepStrictEqual: a TOML table has no prototype, and is still equal.
  if (!holds(live, mine) || !holds(mine, live)) return { edits: [], left: [key] }
  return { edits: [hadIt ? { at: [key], value: before } : { at: [key], remove: true }], left: [] }
}

const serverArgv = (claude, name, { command, args }) => [claude, 'mcp', 'add', '-s', 'user', name, '--', command, ...(args ?? [])]
const removeArgv = (claude, name) => [claude, 'mcp', 'remove', '-s', 'user', name]

// The two ways to change a server: a text edit in the agent's file, or a run of its own command.
function serverOps({ id, key, claude, live, path, app }) {
  if (!claude) {
    return {
      add: (name, entry) => ({ edits: [{ at: [key, name], value: entry }] }),
      replace: (name, entry) => ({ edits: [{ at: [key, name], value: { ...live[name], ...entry } }] }),
      remove: (name) => ({ edits: [{ at: [key, name], remove: true }] }),
    }
  }
  const run = (what, name, argv, undo) => ({
    do: 'run', path, why: `${what} MCP server ${name} for ${app.name}`, asks: false, argv, undo, server: { app: id, name },
  })
  const add = (name, entry) => run('add', name, serverArgv(claude, name, entry), removeArgv(claude, name))
  const remove = (name, was) => run('remove', name, removeArgv(claude, name), serverArgv(claude, name, was))
  return {
    add: (name, entry) => ({ runs: [add(name, entry)] }),
    replace: (name, entry, was) => ({ runs: [remove(name, was), add(name, entry)] }),
    remove: (name, was) => ({ runs: [remove(name, was)] }),
  }
}

const isEmpty = (value) => value === undefined || value === null || value === '' || (typeof value === 'object' && Object.keys(value).length === 0)

// Still what we wrote: nothing the device added, bar what `claude mcp add` writes itself (type stdio, an empty env).
function stillOurs(live, mine) {
  if (!holds(live, mine)) return false
  return Object.entries(live).every(([field, value]) => (
    Object.hasOwn(mine, field) || isEmpty(value) || (field === 'type' && value === 'stdio')
  ))
}

function planServers({ id, app, live, wanted, claimed, path, claude }) {
  const result = { edits: [], runs: [], left: [], warnings: [], servers: {} }
  const found = isObject(live[app.mcp.key]) ? live[app.mcp.key] : {}
  const ops = serverOps({ id, key: app.mcp.key, claude, live: found, path, app })
  const apply = ({ edits = [], runs = [] }) => {
    result.edits.push(...edits)
    result.runs.push(...runs)
  }
  for (const [name, entry] of Object.entries(wanted)) {
    const mine = claimed[name]
    if (Object.hasOwn(found, name) && holds(found[name], entry)) {
      if (mine) result.servers[name] = entry
    } else if (!Object.hasOwn(found, name)) {
      apply(ops.add(name, entry))
      result.servers[name] = entry
    } else if (mine && stillOurs(found[name], mine)) {
      apply(ops.replace(name, entry, mine))
      result.servers[name] = entry
    } else {
      result.warnings.push(`${app.name} has an MCP server ${name} in ${path} that is not the default's and not ours; left as it is`)
    }
  }
  for (const [name, mine] of Object.entries(claimed)) {
    if (Object.hasOwn(wanted, name) || !Object.hasOwn(found, name)) continue
    if (stillOurs(found[name], mine)) apply(ops.remove(name, mine))
    else result.left.push({ path, why: `${name}: changed since agent-setup wrote it; left as it is` })
  }
  return result
}

// A server whose command failed keeps the claim it had before this run, or none: the state never claims what
// failed, and the next run tries again.
export function keepEarlierClaims(next, earlier, failed) {
  const mcp = structuredClone(next.mcp)
  for (const { change: { server } } of failed) {
    if (!server) continue
    const before = earlier?.mcp?.[server.app]?.servers?.[server.name]
    const entry = mcp[server.app] ?? { path: APPS[server.app].mcp.path, servers: {} }
    if (before === undefined) delete entry.servers[server.name]
    else entry.servers[server.name] = before
    if (Object.keys(entry.servers).length) mcp[server.app] = entry
    else delete mcp[server.app]
  }
  const { claudePlugins, ...rest } = next
  return { ...rest, mcp, ...keepEarlierPlugins(claudePlugins, earlier, failed) }
}

// A plugin command that failed leaves the claim as it was before the run: an install claims nothing, and an uninstall
// keeps the claim so the next run tries again.
function keepEarlierPlugins(claimed, earlier, failed) {
  const installed = [...(claimed?.installed ?? [])]
  for (const { change: { plugin } } of failed) {
    if (!plugin) continue
    const was = earlier?.claudePlugins?.installed?.includes(plugin.name)
    const at = installed.indexOf(plugin.name)
    if (was && at < 0) installed.push(plugin.name)
    if (!was && at >= 0) installed.splice(at, 1)
  }
  return installed.length ? { claudePlugins: { installed } } : {}
}

function serversSection(id, app, path, wanted, state, claude) {
  return {
    id,
    idle: !Object.keys(wanted?.mcp ?? {}).length && !state.mcp[id],
    plan(live) {
      const claimed = state.mcp[id]?.servers ?? {}
      const result = planServers({ id, app, live, wanted: wanted?.mcp ?? {}, claimed, path, claude })
      const entry = Object.keys(result.servers).length ? { path: app.mcp.path, servers: result.servers } : undefined
      return { id, kind: 'MCP servers', ...result, mcp: entry }
    },
    created: () => Boolean(state.mcp[id]?.created),
    carry(next) {
      if (state.mcp[id]) next.mcp[id] = state.mcp[id]
    },
  }
}

// The ids of the plugins Claude Code has installed for the user. A missing or unreadable record means none.
function installedPlugins(app, home, env) {
  const folder = env[app.folder.variable] ? resolve(env[app.folder.variable]) : join(home, app.folder.path)
  try {
    const { plugins } = JSON.parse(readFileSync(join(folder, 'plugins', 'installed_plugins.json'), 'utf8'))
    const atUser = ([, installs]) => Array.isArray(installs) && installs.some((install) => install?.scope === 'user')
    return new Set(Object.entries(isObject(plugins) ? plugins : {}).filter(atUser).map(([plugin]) => plugin))
  } catch {
    return new Set()
  }
}

// `enabledPlugins` alone installs nothing, so Claude Code's own command installs each enabled plugin it lacks, and
// uninstalls what it installed once the default stops listing it. Only plugins this tool installed are claimed, so a
// plugin the device had stays. Without the command, the pending steps are named and the claims kept.
function planPlugins({ id, app, path, wanted, claude, home, env, earlier }) {
  const result = { runs: [], warnings: [], claimed: [] }
  if (id !== 'claude-code') return result
  const enabled = wanted?.settings?.[id]?.enabledPlugins
  const wantedIds = Object.entries(isObject(enabled) ? enabled : {}).filter(([, on]) => on === true).map(([plugin]) => plugin)
  const installed = installedPlugins(app, home, env)
  const step = (verb, plugin) => {
    const undo = verb === 'install' ? 'uninstall' : 'install'
    return {
      do: 'run', path, why: `${verb} plugin ${plugin} for ${app.name}`, asks: false,
      argv: [claude, 'plugin', verb, plugin], undo: [claude, 'plugin', undo, plugin], plugin: { name: plugin, verb },
    }
  }
  const lacking = (verb, plugin, mine) => {
    // Removing: the device may never get Claude Code back, so say what to run by hand.
    if (!claude && !wanted) {
      result.warnings.push(`${app.name} is not installed, so plugin ${plugin} is not ${verb}ed: run \`claude plugin ${verb} ${plugin}\` once it is.`)
      return mine
    }
    if (claude) result.runs.push(step(verb, plugin))
    else result.warnings.push(`${app.name} not found: plugin ${plugin} is ${verb}ed on a later run`)
    return Boolean(claude) || mine
  }
  for (const plugin of wantedIds) {
    const mine = earlier.includes(plugin)
    if (installed.has(plugin) ? mine : lacking('install', plugin, mine)) result.claimed.push(plugin)
  }
  for (const plugin of earlier.filter((one) => !wantedIds.includes(one) && installed.has(one))) {
    if (!claude) result.claimed.push(plugin)
    lacking('uninstall', plugin)
  }
  return result
}

function settingsSection(id, app, path, wanted, state, plugins) {
  const claimsPlugins = id === 'claude-code' && Boolean(state.claudePlugins)
  return {
    id,
    idle: !Object.keys(wanted?.settings?.[id] ?? {}).length && !state.settings[id] && !claimsPlugins,
    plan(live) {
      const claimed = state.settings[id] ?? { keys: {} }
      const { edits, left, keys, was } = planKeys({ live, wanted: wanted?.settings?.[id] ?? {}, claimed, path, growingLists: app.growingLists })
      const entry = Object.keys(keys).length
        ? { path: app.settings.path, format: app.settings.format, keys, ...(Object.keys(was).length && { was }) }
        : undefined
      const { runs, warnings, claimed: claimedPlugins } = plugins(state.claudePlugins?.installed ?? [])
      return { id, kind: 'settings', edits, runs, left, warnings, settings: entry, claudePlugins: claimedPlugins }
    },
    created: () => Boolean(state.settings[id]?.created),
    carry(next) {
      if (state.settings[id]) next.settings[id] = state.settings[id]
      if (claimsPlugins) next.claudePlugins = state.claudePlugins
    },
  }
}

// Every agent's file, with the sections that read and edit it. Codex has one file for both.
function collectFiles({ wanted, home, state, env }) {
  const files = new Map()
  const section = (path, format, add, readOnly = false) => {
    if (!files.has(path)) files.set(path, { format, sections: [], readOnly })
    files.get(path).sections.push(add)
  }
  const claude = findExecutable('claude', env.PATH)
  for (const [id, app] of Object.entries(APPS)) {
    const settingsPath = join(home, app.settings.path)
    section(settingsPath, app.settings.format, settingsSection(id, app, settingsPath, wanted, state, (earlier) => planPlugins({ id, app, path: settingsPath, wanted, claude, home, env, earlier })))
    const viaCommand = app.mcp.viaCommand && claude
    const mcpPath = viaCommand ? commandFile(app, home, env) : join(home, app.mcp.path)
    section(mcpPath, app.mcp.format, serversSection(id, app, mcpPath, wanted, state, viaCommand ? claude : undefined), Boolean(viaCommand))
  }
  return files
}

// The file an agent's own command keeps its servers in: in the folder the agent's variable names, when it is set.
function commandFile(app, home, env) {
  const folder = app.mcp.inFolder && env[app.folder.variable]
  return folder ? join(resolve(folder), app.mcp.inFolder) : join(home, app.mcp.path)
}

export function findExecutable(name, searchPath = '') {
  for (const folder of searchPath.split(delimiter).filter(Boolean)) {
    const path = join(folder, name)
    try {
      accessSync(path, constants.X_OK)
      if (statSync(path).isFile()) return path
    } catch {
      // not in this folder
    }
  }
  return undefined
}

function lookThrough(path) {
  return existsSync(path) ? { kind: 'file', data: readFileSync(path) } : { kind: 'absent' }
}

function writeReason(planned) {
  const editing = planned.filter((one) => one.edits.length)
  const names = [...new Set(editing.map((one) => APPS[one.id].name))]
  return `${[...new Set(editing.map((one) => one.kind))].join(' and ')} for ${names.join(' and ')}`
}

// What is left after giving back: JSON holding only empty objects, or TOML holding only blanks.
function holdsNothing(text, format) {
  if (format === 'toml') return text.trim() === ''
  const empty = (value) => isObject(value) && Object.values(value).every(empty)
  return empty(readKeys(text, format))
}

function planFile(path, { format, sections, readOnly }, { home, backups }, part, next) {
  // Nothing named: the file is not this step's.
  if (sections.every((section) => section.idle)) return
  const carryAll = (why) => {
    part.left.push({ path, why })
    for (const section of sections) section.carry(next)
  }
  try {
    // Claude Code's own command writes its file, so a link there only has to be read through.
    const linked = !readOnly && linkAbove(home, path)
    if (linked) return carryAll(linked)
    const here = readOnly ? lookThrough(path) : look(path)
    if (here.kind === 'link') return carryAll(`a link is there (to ${here.target})`)
    if (!['absent', 'file'].includes(here.kind)) return carryAll(`a ${here.kind === 'dir' ? 'folder' : here.kind} is there, not a file`)
    const text = here.kind === 'file' ? here.data.toString('utf8') : ''
    const live = readKeys(text, format)
    const planned = sections.map((section) => section.plan(live))
    const edits = readOnly ? [] : planned.flatMap((one) => one.edits)
    const written = edits.length ? editKeys(text, format, edits) : text
    // The file is ours to take away again only if this tool made it.
    const created = !readOnly && (here.kind === 'absent' || sections.some((section) => section.created()))
    const stamp = (entry) => ({ ...entry, ...(created && { created: true }) })
    for (const one of planned) {
      part.left.push(...one.left)
      part.warnings.push(...one.warnings)
      if (one.settings) next.settings[one.id] = stamp(one.settings)
      if (one.claudePlugins?.length) next.claudePlugins = { installed: one.claudePlugins }
      if (one.mcp) next.mcp[one.id] = stamp(one.mcp)
    }
    const runs = planned.flatMap((one) => one.runs)
    const keptEntries = planned.some((one) => one.settings || one.mcp)
    if (created && here.kind === 'file' && !keptEntries && holdsNothing(written, format)) {
      part.changes.push({ do: 'remove', path, why: `${writeReason(planned)} given back`, asks: true, seen: fingerprint(here) })
    } else if (written !== text) {
      part.changes.push({
        do: 'write', path, why: writeReason(planned), asks: false,
        ...(here.kind === 'file' && { backup: backupPathFor(backups, home, path) }),
        seen: fingerprint(here), data: Buffer.from(written), mode: here.kind === 'file' ? here.mode : NEW_FILE_MODE,
      })
    }
    // After the write: a command may rewrite this very file, and the write checks the file is as the plan saw it.
    part.changes.push(...runs)
  } catch (error) {
    // Only trouble with the file itself; a bug in the planner must not pose as one.
    if (!(error instanceof Unreadable) && !error.code) throw error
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
  for (const [path, file] of collectFiles({ wanted, home, state, env })) {
    planFile(path, file, { home, backups }, part, part.state)
  }
  return part
}
