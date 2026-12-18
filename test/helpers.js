import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after } from 'node:test'

const made = []

// A folder whose name holds a space, so unquoted paths break.
export function tempFolder(label = 'folder') {
  const folder = mkdtempSync(join(tmpdir(), `agent setup ${label} `))
  made.push(folder)
  return folder
}

after(() => {
  for (const folder of made) {
    rmSync(folder, { recursive: true, force: true })
  }
})

export function put(folder, files) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(folder, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
}

export const runnable = (path) => chmodSync(path, 0o755)

// A default config in memory plus the plugin folders its plan reads from `root`.
// plugins: { name: { skills?: [names] (an outside plugin), agents?, source? } }; without skills it is one skill at the root.
export function makeDefault(plugins = {}) {
  const root = tempFolder('root')
  const wanted = {
    settings: {}, mcp: {}, rules: Buffer.from('my rules\n'),
    dotfiles: { ghostty: { to: '.config/ghostty', files: [{ path: 'config', data: Buffer.from('font-size = 14\n'), mode: 0o644 }] } },
    plugins: {},
  }
  for (const [name, { skills, agents, source }] of Object.entries(plugins)) {
    wanted.plugins[name] = { ...(agents && { agents }), ...((source || skills) && { source: source ?? 'github:x/y' }) }
    if (skills) {
      put(root, { [`plugins/${name}/LICENSE`]: 'MIT', ...Object.fromEntries(skills.map((s) => [`plugins/${name}/${s}/SKILL.md`, `# ${s}`])) })
    } else {
      put(root, { [`plugins/${name}/SKILL.md`]: `# ${name}` })
    }
  }
  return { root, wanted }
}

export function makeDevice() {
  const home = join(tempFolder('home'), 'my home')
  mkdirSync(home)
  return { home, backups: join(tempFolder('state'), 'backups', 't1') }
}

// Every path under a folder, links shown by target, for comparing a device before and after.
export function snapshot(folder) {
  const out = {}
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name)
      const key = full.slice(folder.length)
      if (entry.isSymbolicLink()) out[key] = `-> ${readlinkSync(full)}`
      else if (entry.isDirectory()) { out[key] = 'dir'; walk(full) }
      else out[key] = readFileSync(full, 'utf8')
    }
  }
  walk(folder)
  return out
}

// The fake's program. It keeps its servers where the real `claude mcp` does, in $CLAUDE_CONFIG_DIR/.claude.json, or
// else ~/.claude.json, and writes nowhere outside ALLOWED, so an inherited HOME cannot reach the real one.
const FAKE_CLAUDE = `import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
const [command, verb, scopeFlag, scope, name, dashes, program, ...args] = process.argv.slice(2)
const stop = (code, line) => { process.stderr.write(line + '\\n'); process.exit(code) }
const folder = process.env.CLAUDE_CONFIG_DIR || process.env.HOME
if (!folder) stop(2, 'no HOME')
const file = join(resolve(folder), '.claude.json')
let existing = dirname(file)
while (!existsSync(existing)) existing = dirname(existing)
if (!(realpathSync(existing) + sep).startsWith(ALLOWED + sep)) stop(2, 'refusing to write ' + file)
if (FAILS) stop(1, 'failing on purpose')
if (command === 'plugin') {
  // Records an install where Claude Code does, in <config folder>/plugins/installed_plugins.json.
  const record = join(process.env.CLAUDE_CONFIG_DIR ? resolve(process.env.CLAUDE_CONFIG_DIR) : join(folder, '.claude'), 'plugins', 'installed_plugins.json')
  const known = existsSync(record) ? JSON.parse(readFileSync(record, 'utf8')) : { version: 2, plugins: {} }
  if (verb === 'install') {
    known.plugins[scopeFlag] = [{ scope: 'user' }]
    // The real command rewrites settings.json itself, in its own formatting.
    const settingsFile = resolve(dirname(record), '..', 'settings.json')
    const settings = existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, 'utf8')) : {}
    settings.extraKnownMarketplaces = { ...settings.extraKnownMarketplaces, [scopeFlag.split('@')[1]]: { source: { source: 'github' } } }
    settings.enabledPlugins = { ...settings.enabledPlugins, [scopeFlag]: true }
    mkdirSync(dirname(settingsFile), { recursive: true })
    writeFileSync(settingsFile, JSON.stringify(settings, null, 4))
  } else if (verb === 'uninstall') {
    // Like the real command: an absent plugin is an error. It drops its own enabledPlugins entry and keeps the marketplace.
    if (!Object.hasOwn(known.plugins, scopeFlag)) stop(1, 'Plugin ' + scopeFlag + ' is not installed')
    delete known.plugins[scopeFlag]
    const settingsFile = resolve(dirname(record), '..', 'settings.json')
    if (existsSync(settingsFile)) {
      const settings = JSON.parse(readFileSync(settingsFile, 'utf8'))
      if (settings.enabledPlugins) delete settings.enabledPlugins[scopeFlag]
      writeFileSync(settingsFile, JSON.stringify(settings, null, 4))
    }
  } else {
    stop(2, 'unexpected arguments')
  }
  mkdirSync(dirname(record), { recursive: true })
  writeFileSync(record, JSON.stringify(known, null, 2))
  process.exit(0)
}
if (command !== 'mcp' || scopeFlag !== '-s' || scope !== 'user' || !name) stop(2, 'unexpected arguments')
const data = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
const servers = data.mcpServers ?? {}
if (verb === 'add') {
  if (Object.hasOwn(servers, name)) stop(1, 'MCP server ' + name + ' already exists in user config')
  if (dashes !== '--' || !program) stop(2, 'unexpected arguments')
  servers[name] = { type: 'stdio', command: program, args, env: {} }
} else if (verb === 'remove') {
  if (!Object.hasOwn(servers, name)) stop(1, 'No user-scoped MCP server found with name: ' + name)
  delete servers[name]
} else {
  stop(2, 'unexpected arguments')
}
mkdirSync(dirname(file), { recursive: true })
writeFileSync(file, JSON.stringify({ ...data, mcpServers: servers }, null, 2))
`

const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`

// A `claude` in its own bin folder that keeps servers as the real one does and refuses, with exit 1, to add a name
// it already holds or remove one it does not, and records `plugin install` and `plugin uninstall`; with `fails`, every
// call exits 1. Each call's arguments are logged.
export function fakeClaude({ fails = false } = {}) {
  const bin = tempFolder('bin')
  const log = join(bin, 'claude.log')
  const program = join(bin, 'claude.mjs')
  const allowed = realpathSync(tmpdir())
  writeFileSync(program, `const ALLOWED = ${JSON.stringify(allowed)}\nconst FAILS = ${fails}\n${FAKE_CLAUDE}`)
  const claude = join(bin, 'claude')
  writeFileSync(claude, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${quoted(log)}\nexec ${quoted(process.execPath)} ${quoted(program)} "$@"\n`)
  chmodSync(claude, 0o755)
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [])
  return { bin, claude, calls }
}
