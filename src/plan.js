import { existsSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { APPS } from './apps.js'
import { backupPathFor, fingerprint, linkAbove, look, sha256 } from './files.js'

const STATE_VERSION = 1
const INSTALLED_PLUGINS = '.local/share/agent-setup/current/plugins'
const RULES_MODE = 0o644

const emptyPart = () => ({ changes: [], left: [], warnings: [], state: { files: {}, links: {} } })

const defaultBackups = (home) =>
  join(home, '.local/state/agent-setup/backups', new Date().toISOString().replace(/[:.]/g, '-'))

function skillNames(root, name, plugin) {
  const folder = join(root, 'plugins', name)
  if (!existsSync(folder)) return { missing: folder }
  if (!plugin.source) {
    return existsSync(join(folder, 'SKILL.md')) ? { skills: [{ skill: name, atRoot: true }] } : { missing: join(folder, 'SKILL.md') }
  }
  const skills = readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(folder, entry.name, 'SKILL.md')))
    .map((entry) => ({ skill: entry.name, atRoot: false }))
  return { skills }
}

// What the default asks of the device: files to hold and links to make, by absolute path.
function collectWanted({ wanted, root, home }, part) {
  const files = new Map()
  const links = new Map()
  if (!wanted) return { files, links }
  for (const [id, app] of Object.entries(APPS)) {
    files.set(join(home, app.rules), { data: wanted.rules, mode: RULES_MODE, why: `rules for ${app.name}` })
    const override = app.rulesOverride && look(join(home, app.rulesOverride.path))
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
  }
  return { files, links }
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
  part.changes.push({
    do: 'write', path, why, asks: foreign || edited, backup: foreign || edited,
    seen: fingerprint(here), data, mode,
  })
  const backup = foreign ? backupPathFor(ctx.backups, ctx.home, path) : owned?.backup
  part.state.files[key] = { wrote: hash, ...(backup && { backup }) }
}

function planLink(path, { target, why }, here, owned, ctx, part) {
  const key = relative(ctx.home, path)
  if (here.kind === 'link' && here.target === target) {
    if (owned) part.state.links[key] = { ...owned, target }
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
  part.changes.push({
    do: 'link', path, why, asks: foreign || retargeted || Boolean(replacesOurs), backup: foreign || Boolean(replacesOurs),
    seen: fingerprint(here), target,
  })
  const backup = foreign ? backupPathFor(ctx.backups, ctx.home, path) : owned?.backup
  part.state.links[key] = { target, ...(backup && { backup }) }
}

function planRemoval(path, kind, entry, here, ctx, part) {
  const key = relative(ctx.home, path)
  const keep = () => (part.state[kind === 'file' ? 'files' : 'links'][key] = entry)
  if (here.kind === 'absent') return
  const ours = kind === 'file' ? here.kind === 'file' : here.kind === 'link' && here.target === entry.target
  if (!ours) {
    part.left.push({ path, why: `no longer the ${kind} agent-setup made` })
    keep()
    return
  }
  let restore = entry.backup
  if (restore && !existsSync(restore)) {
    part.warnings.push(`backup ${restore} is gone, so ${path} is removed, not restored`)
    restore = undefined
  }
  part.changes.push({
    do: 'remove', path, why: `${kind === 'file' ? 'file' : 'link'} left the default`, asks: true,
    backup: kind === 'file' && here.hash !== entry.wrote, seen: fingerprint(here), ...(restore && { restore }),
  })
}

function planPlacement(ctx) {
  const part = emptyPart()
  const { home, state } = ctx
  const { files, links } = collectWanted(ctx, part)
  const blocked = (path) => {
    const why = linkAbove(home, path)
    if (why) part.left.push({ path, why })
    return Boolean(why)
  }
  for (const [path, file] of files) {
    if (!blocked(path)) planFile(path, file, look(path), state.files[relative(home, path)], ctx, part)
  }
  for (const [path, link] of links) {
    if (!blocked(path)) planLink(path, link, look(path), state.links[relative(home, path)], ctx, part)
  }
  for (const [key, entry] of Object.entries(state.files)) {
    const path = join(home, key)
    if (!files.has(path) && !blocked(path)) planRemoval(path, 'file', entry, look(path), ctx, part)
  }
  for (const [key, entry] of Object.entries(state.links)) {
    const path = join(home, key)
    if (!links.has(path) && !blocked(path)) planRemoval(path, 'link', entry, look(path), ctx, part)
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

export function plan({ wanted, root, home, state, backups = defaultBackups(home) }) {
  const known = structuredClone({
    files: state?.files ?? {}, links: state?.links ?? {}, settings: state?.settings ?? {}, mcp: state?.mcp ?? {},
  })
  return combine(known, [planPlacement({ wanted, root, home, state: known, backups })])
}
