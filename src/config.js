import { readFileSync, readdirSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { APPS } from './apps.js'
import { releaseVersion } from './releases.js'

export class ConfigError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ConfigError'
  }
}

const AGENT_IDS = Object.keys(APPS)
const TOP_LEVEL_FIELDS = ['settings', 'mcp', 'plugins']
const PLUGIN_FIELDS = ['needs', 'agents', 'source', 'tag', 'install', 'follow', 'commit', 'checksum', 'accepted']
const MCP_FIELDS = ['command', 'args']
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)
const isStringList = value => Array.isArray(value) && value.every(item => typeof item === 'string')

// Installed whole, a plugin keeps its commands, hooks and servers; otherwise only its skills are kept.
export const isWhole = (plugin) => plugin.install === 'plugin'
export const follows = (plugin) => plugin.follow === 'latest'

function fail(message) {
  throw new ConfigError(message)
}

function readFile(path, label) {
  try {
    return readFileSync(path)
  } catch {
    return fail(`${label} cannot be read`)
  }
}

function readJson(path, label) {
  try {
    return JSON.parse(readFile(path, label).toString('utf8'))
  } catch (error) {
    if (error instanceof ConfigError) throw error
    return fail(`${label} is not valid JSON`)
  }
}

function checkFields(object, allowed, where) {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) fail(`unknown field "${key}" in ${where}`)
  }
}

function loadSettings(settings) {
  if (!isObject(settings)) fail('settings must be an object')
  for (const [agent, values] of Object.entries(settings)) {
    if (!AGENT_IDS.includes(agent)) fail(`unknown agent "${agent}" in settings`)
    if (!isObject(values)) fail(`settings for ${agent} must be an object`)
  }
  return settings
}

function loadMcp(mcp) {
  if (!isObject(mcp)) fail('mcp must be an object')
  for (const [name, server] of Object.entries(mcp)) {
    if (!isObject(server)) fail(`MCP server "${name}" must be an object`)
    checkFields(server, MCP_FIELDS, `MCP server "${name}"`)
    if (typeof server.command !== 'string') fail(`MCP server "${name}" needs a command string`)
    if ('args' in server && !isStringList(server.args)) fail(`MCP server "${name}" args must be a list of strings`)
  }
  return mcp
}

function loadPlugins(plugins, root) {
  if (!isObject(plugins)) fail('plugins must be an object')
  const result = {}
  for (const [name, plugin] of Object.entries(plugins)) {
    if (!NAME.test(name)) fail(`plugin name "${name}" is not a plain name`)
    if (!isObject(plugin)) fail(`plugin "${name}" must be an object`)
    checkFields(plugin, PLUGIN_FIELDS, `plugin "${name}"`)
    const { needs = [], agents = AGENT_IDS, accepted = {}, source, tag, install, follow, commit, checksum } = plugin
    if (!isStringList(needs)) fail(`plugin "${name}" needs must be a list of names`)
    if (!isStringList(agents)) fail(`plugin "${name}" agents must be a list of agents`)
    for (const agent of agents) {
      if (!AGENT_IDS.includes(agent)) fail(`unknown agent "${agent}" in plugin "${name}"`)
    }
    if (agents.includes('codex') !== agents.includes('pi')) {
      fail(`plugin "${name}": Codex and Pi share a skills folder, so list both or neither`)
    }
    if (!isObject(accepted) || !Object.values(accepted).every(reason => typeof reason === 'string')) {
      fail(`plugin "${name}" accepted must map each finding to a reason`)
    }
    if (source !== undefined && tag === undefined) fail(`plugin "${name}" has a source but no tag`)
    if (source === undefined && (tag !== undefined || commit !== undefined || checksum !== undefined)) {
      fail(`plugin "${name}" has a tag, commit or checksum but no source`)
    }
    if (install !== undefined && install !== 'plugin') {
      fail(`plugin "${name}" install is ${JSON.stringify(install)}: the only value is "plugin"`)
    }
    if (install !== undefined && source === undefined) fail(`plugin "${name}" is installed whole but has no source`)
    if (follow !== undefined && follow !== 'latest') {
      fail(`plugin "${name}" follow is ${JSON.stringify(follow)}: the only value is "latest"`)
    }
    if (follow !== undefined && source === undefined) fail(`plugin "${name}" has follow but no source`)
    result[name] = { needs, agents, accepted }
    for (const [field, value] of Object.entries({ source, tag, install, follow, commit, checksum })) {
      if (value === undefined) continue
      if (typeof value !== 'string') fail(`plugin "${name}" ${field} must be a string`)
      result[name][field] = value
    }
    if (follows(result[name]) && !releaseVersion(name, tag)) {
      fail(`plugin "${name}" follows its releases, so its tag must look like ${name}--v1.2.3`)
    }
    if (source === undefined && !isOwnPlugin(root, name)) {
      fail(`plugin "${name}" has no source and no plugins/${name}/SKILL.md`)
    }
  }
  for (const [name, plugin] of Object.entries(result)) {
    for (const need of plugin.needs) {
      if (!(need in result)) fail(`plugin "${name}" needs "${need}", which is not in the default`)
    }
  }
  return result
}

function isOwnPlugin(root, name) {
  try {
    return lstatSync(join(root, 'plugins', name, 'SKILL.md')).isFile()
  } catch {
    return false
  }
}

function listFiles(folder, prefix = '') {
  const files = []
  for (const entry of readdirSync(join(folder, prefix), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) files.push(...listFiles(folder, path))
    else if (entry.isFile()) files.push({ path, data: readFileSync(join(folder, path)), mode: lstatSync(join(folder, path)).mode & 0o777 })
    else fail(`dotfiles file "${path}" is a link or special file`)
  }
  return files
}

function loadDotfiles(table, root) {
  if (!isObject(table)) fail('dotfiles.json must be an object')
  const folders = new Set()
  try {
    for (const entry of readdirSync(join(root, 'dotfiles'), { withFileTypes: true })) {
      if (entry.isDirectory()) folders.add(entry.name)
    }
  } catch {
    // no dotfiles/ folder: any line then reports its missing folder below
  }
  const result = {}
  for (const [name, target] of Object.entries(table)) {
    if (!NAME.test(name)) fail(`dotfile name "${name}" is not a plain name`)
    if (typeof target !== 'string' || !target.startsWith('~/') || target.length === 2) {
      fail(`dotfile "${name}" goes to "${target}", which is not under ~/`)
    }
    const to = target.slice(2).replace(/\/+$/, '')
    if (to.split('/').some(part => part === '..' || part === '.' || part === '')) {
      fail(`dotfile "${name}" goes to "${target}", which is not a plain path under ~/`)
    }
    if (!folders.has(name)) fail(`dotfile "${name}" has a line in dotfiles.json but no dotfiles/${name}/ folder`)
    result[name] = { to, files: listFiles(join(root, 'dotfiles', name)) }
  }
  for (const name of folders) {
    if (!(name in table)) fail(`dotfiles/${name}/ has no line in dotfiles.json`)
  }
  return result
}

export function loadDefault(root) {
  const config = readJson(join(root, 'config/config.json'), 'config/config.json')
  if (!isObject(config)) fail('config/config.json must be an object')
  checkFields(config, TOP_LEVEL_FIELDS, 'config/config.json')
  const dotfilesTable = readJson(join(root, 'config/dotfiles.json'), 'config/dotfiles.json')
  return {
    settings: loadSettings(config.settings ?? {}),
    mcp: loadMcp(config.mcp ?? {}),
    rules: readFile(join(root, 'config/rules.md'), 'config/rules.md'),
    dotfiles: loadDotfiles(dotfilesTable, root),
    plugins: loadPlugins(config.plugins ?? {}, root),
  }
}
