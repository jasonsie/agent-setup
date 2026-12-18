import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { findExecutable } from './agents.js'
import { APPS } from './apps.js'
import { pluginManifest } from './approve.js'
import { mergeCodexHooks } from './codexHooks.js'
import { isWhole } from './config.js'
import { backupPathFor, fingerprint, linkAbove, look, treeChecksum } from './files.js'
import { Unreadable } from './settings.js'

const INSTALLED_PLUGINS = '.local/share/agent-setup/current/plugins'
const CODEX_HOOKS = '.codex/hooks.json'
const NEW_FILE_MODE = 0o600

// How each agent's own plugin system takes a plugin from a folder, and lets it go. `again` says when a registered
// plugin is registered once more: 'changed', because the agent keeps its own copy of the files; 'copy', because it
// also keeps the real folder behind `current`, which every new copy of this tool replaces; 'never', because it
// reads the files through `current`. `clear` runs before a plugin is registered again, and may fail.
const REGISTRARS = {
  'claude-code': {
    again: 'never',
    add: (run, { folder, name, marketplace }) => [[run, 'plugin', 'marketplace', 'add', folder], [run, 'plugin', 'install', `${name}@${marketplace}`]],
    drop: (run, { name, marketplace }) => [[run, 'plugin', 'uninstall', `${name}@${marketplace}`], [run, 'plugin', 'marketplace', 'remove', marketplace]],
  },
  codex: {
    again: 'copy',
    add: (run, { folder, name, marketplace }) => [[run, 'plugin', 'marketplace', 'add', folder], [run, 'plugin', 'add', `${name}@${marketplace}`]],
    drop: (run, { name, marketplace }) => [[run, 'plugin', 'remove', `${name}@${marketplace}`], [run, 'plugin', 'marketplace', 'remove', marketplace]],
    // Codex refuses a marketplace name it holds from another folder.
    clear: (run, { marketplace }) => [[run, 'plugin', 'marketplace', 'remove', marketplace]],
  },
  pi: {
    again: 'never',
    add: (run, { folder }) => [[run, 'install', folder]],
    drop: (run, { folder }) => [[run, 'remove', folder]],
  },
  antigravity: {
    again: 'changed',
    add: (run, { folder }) => [[run, 'plugin', 'install', folder]],
    drop: (run, { name }) => [[run, 'plugin', 'uninstall', name]],
  },
}

// What this tool records for an agent that holds a plugin: the plugin's checksum, and for an agent that keeps the
// real folder, the copy of this tool it was registered from.
// A claim kept while the agent's command was not found, or after a registration under another marketplace failed:
// the marketplace the plugin was registered under, marked. The next run that finds the command lets that go and
// registers the plugin afresh.
const UNCHECKED = '?'
const unchecked = (marketplace) => `${UNCHECKED}${marketplace}`
const isUnchecked = (had) => had.startsWith(UNCHECKED)
const registeredUnder = (had, marketplace) => (isUnchecked(had) ? had.slice(UNCHECKED.length) : marketplace)

const claimFor = (id, checksum, copy) => (REGISTRARS[id].again === 'copy' && copy ? `${checksum} in ${copy}` : checksum)

function isStale(id, had, checksum, copy) {
  const { again } = REGISTRARS[id]
  if (again === 'never') return false
  // With no copy named (a check from a fresh download), only the files can be compared.
  return again === 'copy' && copy ? had !== claimFor(id, checksum, copy) : !had.startsWith(checksum)
}

// The whole plugins of the default that can be read from `root`, and the names of those that cannot: what the
// device holds for those is carried as it is.
function readWhole({ wanted, root, home }, part) {
  const whole = []
  const unread = new Set()
  for (const [name, plugin] of Object.entries(wanted?.plugins ?? {})) {
    if (!isWhole(plugin)) continue
    const source = join(root, 'plugins', name)
    // A missing folder is already named by the plan of its links.
    if (!existsSync(source)) {
      unread.add(name)
      continue
    }
    try {
      const { marketplace, dependencies } = pluginManifest(source, name)
      whole.push({
        name, agents: plugin.agents ?? Object.keys(APPS), source, folder: join(home, INSTALLED_PLUGINS, name), marketplace,
        checksum: treeChecksum(source), needs: dependencies.map((one) => one.name),
      })
    } catch (error) {
      part.left.push({ path: source, why: `plugin ${name} cannot be registered: ${error.message}` })
      unread.add(name)
    }
  }
  return { whole: dependenciesFirst(whole), unread }
}

// An agent looks a plugin's dependencies up when it installs the plugin, so those are registered first. Plugins
// that depend on each other in a ring keep the default's order.
function dependenciesFirst(whole) {
  const byName = new Map(whole.map((plugin) => [plugin.name, plugin]))
  const ordered = []
  const started = new Set()
  const place = (plugin) => {
    if (started.has(plugin.name)) return
    started.add(plugin.name)
    for (const name of plugin.needs) {
      if (byName.has(name)) place(byName.get(name))
    }
    ordered.push(plugin)
  }
  whole.forEach(place)
  return ordered
}

function planRegistrations({ whole, unread, state, env, home, filesOnly, copy, removing }, part) {
  const next = {}
  const earlier = state.plugins ?? {}
  const commands = Object.fromEntries(Object.entries(APPS).map(([id, app]) => [id, filesOnly ? undefined : findExecutable(app.command, env.PATH)]))
  const unregistered = Object.fromEntries(Object.keys(APPS).map((id) => [id, []]))
  const notLetGo = Object.fromEntries(Object.keys(APPS).map((id) => [id, []]))
  const claim = (name, marketplace, id, value) => {
    next[name] ??= { marketplace, agents: {} }
    next[name].agents[id] = value
  }
  const run = (id, name, what, argv, extra = {}) => part.changes.push({
    do: 'run', path: join(home, INSTALLED_PLUGINS, name), why: `${what} plugin ${name} in ${APPS[id].name}`, asks: false, argv,
    plugin: { name, app: id }, ...extra,
  })
  // An uninstall that fails is named once and let go: what it would take off is no longer this tool's to keep.
  const letGo = (id, name, what, commandLines, extra = {}) => {
    for (const argv of commandLines) run(id, name, what, argv, { letGo: true, ...extra })
  }
  for (const plugin of whole) {
    const { name, marketplace, checksum } = plugin
    const before = earlier[name]
    for (const id of Object.keys(APPS)) {
      const registrar = REGISTRARS[id]
      const had = before?.agents?.[id]
      const from = had === undefined ? undefined : registeredUnder(had, before.marketplace)
      const command = commands[id]
      const wants = plugin.agents.includes(id)
      if (filesOnly) {
        if (had !== undefined) claim(name, before.marketplace, id, had)
      } else if (!command) {
        // What the agent holds is not known until its command is found again; until then the claim is kept, so a
        // later run can still let it go.
        if (had !== undefined) claim(name, marketplace, id, unchecked(from))
        if (wants) unregistered[id].push(name)
        else if (had !== undefined) notLetGo[id].push(name)
      } else if (!wants) {
        if (had !== undefined) letGo(id, name, 'unregister', registrar.drop(command, { ...plugin, marketplace: from }))
      } else if (had === undefined || isUnchecked(had) || from !== marketplace) {
        // Under the same name the registration is made again over what may be there: an uninstall would also take
        // the plugin's own data away.
        if (had !== undefined && from !== marketplace) letGo(id, name, 'unregister', registrar.drop(command, { ...plugin, marketplace: from }))
        // A name the agent already holds from another source would be refused, or would keep that source's files.
        // On a fresh device there is nothing to clear, so its failure is not shown.
        letGo(id, name, 'clear the name for', registrar.clear?.(command, plugin) ?? [], { quiet: true })
        const adds = registrar.add(command, plugin)
        const drops = registrar.drop(command, plugin).reverse()
        adds.forEach((argv, index) => run(id, name, 'register', argv, { undo: drops[index] }))
        claim(name, marketplace, id, claimFor(id, checksum, copy))
      } else if (isStale(id, had, checksum, copy)) {
        letGo(id, name, 'register again', registrar.clear?.(command, plugin) ?? [])
        for (const argv of registrar.add(command, plugin)) run(id, name, 'register again', argv)
        claim(name, marketplace, id, claimFor(id, checksum, copy))
      } else {
        // An agent that reads through `current` holds the files of this run.
        claim(name, marketplace, id, registrar.again === 'never' ? checksum : had)
      }
    }
  }
  const wantedNames = new Set(whole.map((plugin) => plugin.name))
  const carried = new Map()
  // Last registered, first unregistered: a plugin goes before the ones it depends on.
  for (const [name, before] of Object.entries(earlier).reverse()) {
    if (wantedNames.has(name)) continue
    if (unread.has(name) || filesOnly) {
      carried.set(name, structuredClone(before))
      continue
    }
    for (const [id, had] of Object.entries(before.agents ?? {})) {
      if (!REGISTRARS[id]) continue
      const gone = { name, marketplace: registeredUnder(had, before.marketplace), folder: join(home, INSTALLED_PLUGINS, name) }
      if (commands[id]) {
        letGo(id, name, 'unregister', REGISTRARS[id].drop(commands[id], gone))
        continue
      }
      if (!carried.has(name)) carried.set(name, { marketplace: before.marketplace, agents: {} })
      carried.get(name).agents[id] = unchecked(gone.marketplace)
      notLetGo[id].push(name)
    }
  }
  // Claims keep the order they were registered in, so that a plugin is still unregistered before what it needs.
  const ordered = {}
  for (const name of Object.keys(earlier)) {
    if (carried.has(name)) ordered[name] = carried.get(name)
    else if (next[name]) ordered[name] = next[name]
  }
  for (const name of Object.keys(next)) ordered[name] ??= next[name]
  for (const id of Object.keys(APPS)) {
    const { name, command } = APPS[id]
    if (unregistered[id].length > 0) {
      part.warnings.push(`${name}: no ${command} on PATH, so these plugins are not registered or checked in it: ${unregistered[id].join(', ')}. A run that finds it does so.`)
    }
    if (notLetGo[id].length > 0) {
      const after = removing ? 'Unregister them by hand once it is back.' : 'A run that finds it does so.'
      part.warnings.push(`${name}: no ${command} on PATH, so these plugins are not unregistered from it: ${notLetGo[id].join(', ')}. ${after}`)
    }
  }
  if (Object.keys(ordered).length > 0) part.state.plugins = ordered
}

// A plugin's own Codex hooks would lose their trust at each update of the plugin, so they go in ~/.codex/hooks.json,
// where they call commands at a fixed path.
function readCodexHooks(plugin) {
  const file = join(plugin.source, 'hooks/codex.json')
  if (!plugin.agents.includes('codex') || !existsSync(file)) return undefined
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null // read as a file in another shape, and named
  }
}

function planCodexHooks({ whole, unread, state, home, backups }, part) {
  const path = join(home, CODEX_HOOKS)
  const earlier = state.codexHooks ?? {}
  const claimed = earlier.groups ?? {}
  const wanted = {}
  for (const plugin of whole) {
    const hooks = readCodexHooks(plugin)
    if (hooks !== undefined) wanted[plugin.name] = hooks
  }
  // What an unread plugin holds stays as it is.
  for (const name of unread) {
    if (claimed[name]) wanted[name] = { hooks: claimed[name] }
  }
  if (Object.keys(wanted).length === 0 && Object.keys(claimed).length === 0) return
  const carry = (why) => {
    part.left.push({ path, why })
    if (state.codexHooks) part.state.codexHooks = state.codexHooks
  }
  try {
    const linked = linkAbove(home, path)
    if (linked) return carry(linked)
    const here = look(path)
    if (here.kind === 'link') return carry(`a link is there (to ${here.target})`)
    if (!['absent', 'file'].includes(here.kind)) return carry(`a ${here.kind === 'dir' ? 'folder' : here.kind} is there, not a file`)
    const text = here.kind === 'file' ? here.data.toString('utf8') : ''
    const merged = mergeCodexHooks(text, wanted, claimed)
    for (const { plugin, why } of merged.left) part.left.push({ path: join(home, INSTALLED_PLUGINS, plugin, 'hooks/codex.json'), why })
    // The file is ours to take away again only if this tool made it.
    const created = here.kind === 'absent' || Boolean(earlier.created)
    const anyClaim = Object.keys(merged.claimed).length > 0
    const holdsNothing = Object.values(JSON.parse(merged.text.trim() === '' ? '{}' : merged.text)).every((value) => typeof value === 'object' && value !== null && Object.keys(value).length === 0)
    if (created && here.kind === 'file' && !anyClaim && holdsNothing) {
      part.changes.push({ do: 'remove', path, why: 'Codex hooks of plugins given back', asks: true, seen: fingerprint(here) })
    } else if (merged.text !== text) {
      part.changes.push({
        do: 'write', path, why: `Codex hooks of ${Object.keys(wanted).length ? `plugin ${Object.keys(wanted).join(', ')}` : 'plugins given back'}`, asks: false,
        ...(here.kind === 'file' && { backup: backupPathFor(backups, home, path) }),
        seen: fingerprint(here), data: Buffer.from(merged.text), mode: here.kind === 'file' ? here.mode : NEW_FILE_MODE,
      })
    }
    if (anyClaim) part.state.codexHooks = { groups: merged.claimed, ...(created && { created: true }) }
  } catch (error) {
    // Only trouble with the file itself; a bug in the planner must not pose as one.
    if (!(error instanceof Unreadable) && !error.code) throw error
    carry(`${error.message}; left as it is`)
  }
}

// Registers each whole plugin in the agents it is for, through the agent's own plugin system, and merges its Codex
// hooks. `copy` names the copy of this tool that `current` will point to after the run, when that is known.
// With `filesOnly`, no command is run: what the agents hold is left as it is.
export function planPlugins({ wanted, root, home, state, env = {}, backups, filesOnly = false, copy }) {
  const part = { changes: [], left: [], warnings: [], state: {} }
  const { whole, unread } = readWhole({ wanted, root, home }, part)
  planCodexHooks({ whole, unread, state, home, backups }, part)
  planRegistrations({ whole, unread, state, env, home, filesOnly, copy, removing: !wanted }, part)
  return part
}

// A plugin whose command failed keeps the claim it had before this run, or none: the state never claims what
// failed, and the next run tries again. A command that was let go is not tried again. A claim under another
// marketplace was let go in this run, so it comes back marked: the next run lets it go again and registers afresh.
export function keepEarlierPluginClaims(next, earlier, failed) {
  const plugins = structuredClone(next.plugins ?? {})
  for (const { change } of failed) {
    if (!change.plugin || change.letGo) continue
    const { name, app } = change.plugin
    const before = earlier?.plugins?.[name]
    const entry = plugins[name] ?? { marketplace: before?.marketplace, agents: {} }
    const had = before?.agents?.[app]
    if (had === undefined) delete entry.agents[app]
    else if (isUnchecked(had) || before.marketplace === entry.marketplace) entry.agents[app] = had
    else entry.agents[app] = unchecked(before.marketplace)
    if (Object.keys(entry.agents).length > 0) plugins[name] = entry
    else delete plugins[name]
  }
  const { plugins: _dropped, ...rest } = next
  return Object.keys(plugins).length > 0 ? { ...rest, plugins } : rest
}
