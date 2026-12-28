import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { planAgents } from './agents.js'
import { APPS } from './apps.js'
import { isWhole } from './config.js'
import { backupPathFor, fingerprint, linkAbove, look, sha256 } from './files.js'
import { planPlugins } from './plugins.js'

const STATE_VERSION = 1
const INSTALLED_PLUGINS = '.local/share/agent-setup/current/plugins'
const COMMANDS = '.local/bin'
const OWN_COMMAND = 'agent-setup'
// A plugin's command must not stand in for this tool or for an agent this tool runs.
const RESERVED_COMMANDS = new Set([OWN_COMMAND, ...Object.values(APPS).map((app) => app.command)])
const RULES_MODE = 0o644

// An unreadable path is not worth a warning here; the rules file beside it reports the same trouble.
function lookOrAbsent(home, path) {
  try {
    return linkAbove(home, path) ? { kind: 'absent' } : look(path)
  } catch {
    return { kind: 'absent' }
  }
}

const emptyPart = () => ({ changes: [], left: [], warnings: [], state: { files: {}, links: {} }, dropped: new Set() })

function skillNames(root, name, plugin) {
  const folder = join(root, 'plugins', name)
  if (!existsSync(folder)) return { missing: folder }
  if (!plugin.source) {
    return existsSync(join(folder, 'SKILL.md')) ? { skills: [{ skill: name, atRoot: true }] } : { missing: join(folder, 'SKILL.md') }
  }
  // A whole plugin's skills are listed by each agent's own plugin system, so none is linked.
  if (isWhole(plugin)) return { skills: [] }
  const skills = readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(folder, entry.name, 'SKILL.md')))
    .map((entry) => ({ skill: entry.name, atRoot: false }))
  return { skills }
}

// The programs in a whole plugin's bin/: each becomes a command on the device.
function commandNames(root, name) {
  const folder = join(root, 'plugins', name, 'bin')
  if (!existsSync(folder)) return []
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && (statSync(join(folder, entry.name)).mode & 0o111) !== 0)
    .map((entry) => entry.name)
    .sort()
}

// What the default asks of the device: files to hold and links to make, by absolute path.
function collectWanted({ wanted, root, home }, part) {
  const files = new Map()
  const links = new Map()
  const commandsTaken = new Map()
  const missingPlugins = new Set()
  if (!wanted) return { files, links, missingPlugins }
  for (const [id, app] of Object.entries(APPS)) {
    files.set(join(home, app.rules), { data: wanted.rules, mode: RULES_MODE, why: `rules for ${app.name}` })
    const overridePath = app.rulesOverride && join(home, app.rulesOverride.path)
    const override = overridePath && lookOrAbsent(home, overridePath)
    if (override && override.kind !== 'absent' && (app.rulesOverride.emptyHides || override.size > 0)) {
      part.warnings.push(`${join(home, app.rulesOverride.path)} hides the rules ${app.name} would read`)
    }
  }
  for (const [name, { to, files: dotfiles }] of Object.entries(wanted.dotfiles)) {
    for (const file of dotfiles) {
      files.set(join(home, to, file.path), { data: file.data, mode: file.mode, why: `dotfile ${name}: ${file.path}` })
    }
  }
  for (const [name, plugin] of Object.entries(wanted.plugins)) {
    const { skills, missing } = skillNames(root, name, plugin)
    if (missing) {
      part.left.push({ path: missing, why: `plugin ${name} is not in the installed copy` })
      missingPlugins.add(name)
      continue
    }
    const folders = new Set((plugin.agents ?? Object.keys(APPS)).map((id) => APPS[id].skills))
    for (const { skill, atRoot } of skills) {
      const target = join(home, INSTALLED_PLUGINS, name, ...(atRoot ? [] : [skill]))
      for (const folder of folders) {
        const path = join(home, folder, skill)
        if (links.has(path)) {
          part.left.push({ path, why: `skill name ${skill} is taken by plugin ${links.get(path).plugin}` })
        } else {
          links.set(path, { target, plugin: name, why: `skill ${skill}` })
        }
      }
    }
    for (const command of isWhole(plugin) ? commandNames(root, name) : []) {
      const path = join(home, COMMANDS, command)
      // Two names that differ only in case are one file on a disk that ignores case.
      const taken = commandsTaken.get(command.toLowerCase())
      if (RESERVED_COMMANDS.has(command.toLowerCase())) {
        part.left.push({ path, why: `plugin ${name} has a command named ${command}, which is ${command.toLowerCase() === OWN_COMMAND ? "this tool's own" : "an agent's"}` })
      } else if (taken) {
        part.left.push({ path, why: `command name ${command} of plugin ${name} is taken by plugin ${taken}` })
      } else {
        commandsTaken.set(command.toLowerCase(), name)
        links.set(path, { target: join(home, INSTALLED_PLUGINS, name, 'bin', command), plugin: name, why: `command ${command} of plugin ${name}`, overOursOnly: true })
      }
    }
  }
  return { files, links, missingPlugins }
}

function planFile(path, { data, mode, why }, here, owned, ctx, part) {
  const key = relative(ctx.home, path)
  const hash = sha256(data)
  if (here.kind === 'file' && here.hash === hash) {
    if (owned) part.state.files[key] = { ...owned, wrote: hash }
    return
  }
  if (!['absent', 'file'].includes(here.kind)) {
    part.left.push({ path, why: `a ${here.kind === 'dir' ? 'folder' : here.kind} is there, not a file` })
    return
  }
  const foreign = here.kind === 'file' && !owned
  const edited = here.kind === 'file' && owned && here.hash !== owned.wrote
  const newBackup = backupPathFor(ctx.backups, ctx.home, path)
  part.changes.push({
    do: 'write', path, why, asks: foreign || edited, ...((foreign || edited) && { backup: newBackup }),
    seen: fingerprint(here), data, mode,
  })
  const backup = foreign ? newBackup : owned?.backup
  part.state.files[key] = { wrote: hash, ...(backup && { backup }) }
}

function planLink(path, { target, why, overOursOnly }, here, owned, ctx, part) {
  const key = relative(ctx.home, path)
  if (here.kind === 'link' && here.target === target) {
    if (owned) part.state.links[key] = { ...owned, target }
    return
  }
  // A command folder holds other tools' programs: one this tool did not make is never moved aside.
  if (overOursOnly && !owned && ['file', 'dir'].includes(here.kind)) {
    part.left.push({ path, why: `a ${here.kind === 'dir' ? 'folder' : 'file'} we did not make is there` })
    return
  }
  if (here.kind === 'link' && !owned) {
    part.left.push({ path, why: `a link we did not make is there (to ${here.target})` })
    return
  }
  if (here.kind === 'other') {
    part.left.push({ path, why: 'something that is not a file, folder or link is there' })
    return
  }
  const foreign = ['file', 'dir'].includes(here.kind) && !owned
  const retargeted = here.kind === 'link' && here.target !== owned.target
  const replacesOurs = ['file', 'dir'].includes(here.kind) && owned
  const newBackup = backupPathFor(ctx.backups, ctx.home, path)
  // The device's own link goes to the backups as a link. As with an edit to our file, the state keeps the backup
  // of what was there before agent-setup, which is what `remove` gives back.
  part.changes.push({
    do: 'link', path, why, asks: foreign || retargeted || Boolean(replacesOurs),
    ...((foreign || retargeted || replacesOurs) && { backup: newBackup }), seen: fingerprint(here), target,
  })
  const backup = foreign ? newBackup : owned?.backup
  part.state.links[key] = { target, ...(backup && { backup }) }
}

function planRemoval(path, kind, entry, ctx, part) {
  let restore = entry.backup
  if (restore && !existsSync(restore)) {
    part.warnings.push(`backup ${restore} is gone, so ${path} is not restored`)
    restore = undefined
  }
  const key = `${kind}:${relative(ctx.home, path)}`
  // A path that is no longer ours is named once, with where the owner's original is, then forgotten, so that
  // `remove` can finish.
  const letGo = (why) => {
    part.left.push({ path, why: restore ? `${why}; what was there before agent-setup is in ${restore}` : why })
    part.dropped.add(key)
  }
  const linked = linkAbove(ctx.home, path)
  if (linked) return letGo(`${linked}, so agent-setup does not touch it: delete it by hand if you no longer want it`)
  const here = look(path)
  if (here.kind === 'absent') {
    part.dropped.add(key)
    // Someone deleted our file or link; the owner's original is still worth giving back.
    if (restore) {
      part.changes.push({ do: 'remove', path, why: `${kind} left the default`, asks: true, seen: 'absent', restore })
    }
    return
  }
  const ours = kind === 'file' ? here.kind === 'file' : here.kind === 'link' && here.target === entry.target
  if (!ours) return letGo(`no longer the ${kind} agent-setup made, so it stays`)
  const edited = kind === 'file' && here.hash !== entry.wrote
  part.dropped.add(key)
  part.changes.push({
    do: 'remove', path, why: `${kind} left the default`, asks: true,
    ...(edited && { backup: backupPathFor(ctx.backups, ctx.home, path) }),
    seen: fingerprint(here), ...(restore && { restore }),
  })
}

const pluginOf = (target, home) => relative(join(home, INSTALLED_PLUGINS), target).split('/')[0]

function planPlacement(ctx) {
  const part = emptyPart()
  const { home, state } = ctx
  const { files, links, missingPlugins } = collectWanted(ctx, part)
  // A path that cannot be planned goes to left; its state entry is carried on below.
  const caught = (path, plan) => {
    try {
      plan()
    } catch (error) {
      part.left.push({ path, why: error.message })
    }
  }
  const guarded = (path, plan) => caught(path, () => {
    const why = linkAbove(home, path)
    if (why) part.left.push({ path, why })
    else plan()
  })
  for (const [path, file] of files) {
    guarded(path, () => planFile(path, file, look(path), state.files[relative(home, path)], ctx, part))
  }
  for (const [path, link] of links) {
    guarded(path, () => planLink(path, link, look(path), state.links[relative(home, path)], ctx, part))
  }
  for (const [key, entry] of Object.entries(state.files)) {
    const path = join(home, key)
    if (!files.has(path)) caught(path, () => planRemoval(path, 'file', entry, ctx, part))
  }
  for (const [key, entry] of Object.entries(state.links)) {
    const path = join(home, key)
    if (links.has(path) || missingPlugins.has(pluginOf(entry.target, home))) continue
    caught(path, () => planRemoval(path, 'link', entry, ctx, part))
  }
  for (const [kind, table] of [['file', 'files'], ['link', 'links']]) {
    for (const [key, entry] of Object.entries(state[table])) {
      if (!(key in part.state[table]) && !part.dropped.has(`${kind}:${key}`)) part.state[table][key] = entry
    }
  }
  return part
}

// Each planner returns a part: { changes, left, warnings, state }. Another planner's part joins here.
function combine(state, parts) {
  const next = { version: STATE_VERSION, files: {}, links: {}, settings: state.settings, mcp: state.mcp }
  const result = { changes: [], left: [], warnings: [], next }
  for (const part of parts) {
    result.changes.push(...part.changes)
    result.left.push(...part.left)
    result.warnings.push(...part.warnings)
    const { files, links, ...others } = part.state
    Object.assign(next.files, files)
    Object.assign(next.links, links)
    Object.assign(next, others)
  }
  return result
}

// `env` stands in for process.env, which this module never reads. With `filesOnly`, no agent's command is run:
// only files and links are planned. `copy` names the copy of this tool the device will run after this plan.
export function plan({ wanted, root, home, state, backups, env = {}, filesOnly = false, copy }) {
  if (!backups) throw new Error('plan needs the backups folder that apply will use')
  const known = structuredClone({
    files: state?.files ?? {}, links: state?.links ?? {}, settings: state?.settings ?? {}, mcp: state?.mcp ?? {},
    ...(state?.claudePlugins && { claudePlugins: state.claudePlugins }),
    ...(state?.plugins && { plugins: state.plugins }), ...(state?.codexHooks && { codexHooks: state.codexHooks }),
  })
  // An agent's own plugin command rewrites its settings file, so every plugin command comes after every write: the
  // plugins part is last. (`claude mcp add` comes earlier; it writes only ~/.claude.json, which nothing here writes.) Without a PATH no command is found, and what a command would do is written to the agent's file.
  return combine(known, [
    planPlacement({ wanted, root, home, state: known, backups }),
    planAgents({ wanted, home, state: known, env: filesOnly ? { ...env, PATH: '' } : env, backups }),
    planPlugins({ wanted, root, home, state: known, env, backups, filesOnly, copy }),
  ])
}
