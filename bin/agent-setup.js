#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { readFileSync, realpathSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { keepEarlierClaims } from '../src/agents.js'
import { apply } from '../src/apply.js'
import { approve, listReleases } from '../src/approve.js'
import { alteredPlugins, build, fetchBundle, pluginTags, readBuild, readUnpacked } from '../src/bundle.js'
import { ConfigError, loadDefault } from '../src/config.js'
import { checkPlugins, unseenReleases } from '../src/follow.js'
import { copyName, freeName, installSelf, linkOnOurPaths, paths, readState, removeSelf, saveState, stamp } from '../src/install.js'
import { plan } from '../src/plan.js'
import { keepEarlierPluginClaims } from '../src/plugins.js'
import { waitForEnter } from '../src/prompt.js'
import { shownVersion } from '../src/releases.js'
import { escapeControls } from '../src/scan.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const home = homedir()
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
// Plugin names, skill names and paths come from text we do not write, so every line is escaped on the way out.
const say = (line) => console.log(escapeControls(line))
const complain = (line) => console.error(escapeControls(line))
// Sets up files and links only, and runs no agent's command: for a machine image built before any agent starts.
const FILES_ONLY = '--files-only'

function insideInstalledCopy() {
  try {
    return (root + sep).startsWith(realpathSync(paths(home).share) + sep)
  } catch {
    return false
  }
}

function runCommand([program, ...args]) {
  const result = spawnSync(program, args, { encoding: 'utf8' })
  if (result.error || result.status !== 0) {
    throw new Error(`${[program, ...args].join(' ')} failed: ${(result.error?.message ?? result.stderr).trim()}`)
  }
}

const shown = (path) => (path.startsWith(home + sep) ? `~/${relative(home, path)}` : path)

// A command that failed during apply is left, as a path the plan could not do is. One that was let go is only named.
const blocking = (failed) => failed.filter(({ change }) => !change.letGo)

function showFailed(failed) {
  for (const { change, error } of failed) {
    if (change.quiet) continue
    say(`${change.letGo ? 'skipped' : 'cannot'}: ${shown(change.path)} - ${change.why}: ${error.message}`)
  }
}

// The state never claims what failed: a server or plugin keeps the claim it had before the run.
const withoutFailed = (next, state, failed) => keepEarlierPluginClaims(keepEarlierClaims(next, state, failed), state, failed)

function show({ changes, left, warnings }) {
  for (const change of changes) {
    const what = change.do === 'run' ? `run   ${change.argv.join(' ')}` : `${change.do.padEnd(6)}${shown(change.path)}`
    say(`${what}  - ${change.why}${change.asks ? ' (asks)' : ''}`)
  }
  for (const warning of warnings) say(`warning: ${warning}`)
  for (const { path, why } of left) say(`cannot: ${shown(path)} - ${why}`)
}

function planFor(wanted, { filesOnly = false, copy } = {}) {
  const state = readState(home)
  const backups = join(paths(home).backups, freeName(paths(home).backups, stamp()))
  const env = Object.fromEntries(['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR', 'PATH'].map((name) => [name, process.env[name]]))
  return { state, result: plan({ wanted, root, home, state, backups, env, filesOnly, copy }) }
}

// Runs a freshly downloaded bundle with the same words, marked as fetched, and returns its exit code.
function runDownloaded(words, version) {
  const folder = fetchBundle({ repository: manifest.repository, version })
  try {
    const child = spawnSync(process.execPath, [join(folder, 'bin/agent-setup.js'), ...words], {
      stdio: 'inherit', env: { ...process.env, AGENT_SETUP_FETCHED: '1' },
    })
    return child.status ?? 1
  } finally {
    rmSync(dirname(folder), { recursive: true, force: true })
  }
}

function hintForPath() {
  const folder = paths(home).binFolder
  if (!(process.env.PATH ?? '').split(delimiter).some((entry) => entry && resolve(entry) === folder)) {
    say('~/.local/bin is not on your PATH. Add this line to your shell profile:')
    say('  export PATH="$HOME/.local/bin:$PATH"')
  }
}

async function setUp(words, { filesOnly = false } = {}) {
  const [command = 'apply', version] = words
  const downloaded = (asked) => runDownloaded(filesOnly ? [...words, FILES_ONLY] : words, asked)
  const fetched = process.env.AGENT_SETUP_FETCHED === '1'
  const inside = insideInstalledCopy()
  const built = readBuild(root)
  const altered = built ? alteredPlugins(root, built) : []
  const sound = Boolean(built) && altered.length === 0
  if (!sound && fetched) {
    complain(built ? `plugins differ from the bundle's checksums: ${altered.join(', ')}. Nothing is written.` : 'this is not a bundle. Nothing is written.')
    return 1
  }
  if (!fetched && command === 'update') return downloaded(version)
  if (!fetched && !sound) {
    if (command === 'check' && built && inside) {
      complain(`plugins differ from the bundle's checksums: ${altered.join(', ')}`)
      return 1
    }
    // An installed copy puts its own version back; only a copy with no build.json takes the newest.
    return downloaded(built && inside ? built.version : undefined)
  }
  if (command !== 'check') {
    const why = linkOnOurPaths(home)
    if (why) {
      complain(`${why}, so nothing is written`)
      return 1
    }
  }
  // The copy the device runs after this: the one this runs from, or a new one. A check installs none.
  const copy = inside ? basename(root) : command === 'check' ? undefined : copyName(home, manifest.version)
  const { state, result } = planFor(loadDefault(root), { filesOnly, copy })
  show(result)
  if (command !== 'check') {
    const had = pluginTags(paths(home).current)
    for (const [name, tag] of Object.entries(pluginTags(root))) {
      if (had[name] && tag && had[name] !== tag) say(`plugin ${name}: ${shownVersion(name, had[name])} → ${shownVersion(name, tag)}`)
    }
  }
  // Only this always runs the newest bundle: an older one could ask for an approval already given.
  if (command === 'update' && version === undefined) {
    for (const [name, { held }] of Object.entries(built.followed ?? {})) {
      if (held) say(`plugin ${name}: ${shownVersion(name, held.tag)} is held back until you approve it. In the agent-setup repo: node bin/agent-setup.js plugin approve ${name}`)
    }
  }
  const anything = result.changes.length > 0 || result.left.length > 0
  if (command === 'check') {
    say(anything ? '' : 'nothing to do')
    return anything ? 1 : 0
  }
  if (result.changes.some((change) => change.asks) && process.stdin.isTTY && !(await waitForEnter())) return 1
  let code = result.left.length > 0 ? 1 : 0
  let install
  if (!inside) {
    install = installSelf({ root, home, version: manifest.version, name: copy })
    for (const { path, why } of install.left) say(`cannot: ${shown(path)} - ${why}`)
    if (install.left.length > 0) code = 1
  }
  let failed
  try {
    ({ failed } = apply(result.changes, { home, run: runCommand }))
  } catch (error) {
    install?.undo()
    complain(`stopped, nothing changed: ${error.message}`)
    return 1
  }
  showFailed(failed)
  if (blocking(failed).length > 0) code = 1
  const next = withoutFailed(result.next, state, failed)
  try {
    if (!state || JSON.stringify(state) !== JSON.stringify(next)) saveState(home, next)
  } catch (error) {
    complain(`the changes are made, but state.json was not saved: ${error.message}`)
    code = 1
  }
  install?.done()
  say(result.changes.length === 0 ? 'nothing to do' : `done: ${result.changes.length - failed.length} change(s)`)
  if (install && install.left.length === 0) hintForPath()
  return code
}

async function remove() {
  const why = linkOnOurPaths(home)
  if (why) {
    complain(`${why}, so nothing is written`)
    return 1
  }
  const { state, result } = planFor(null)
  show(result)
  if (result.changes.some((change) => change.asks) && process.stdin.isTTY && !(await waitForEnter())) return 1
  let failed
  try {
    ({ failed } = apply(result.changes, { home, run: runCommand }))
  } catch (error) {
    complain(`stopped, nothing changed: ${error.message}`)
    return 1
  }
  showFailed(failed)
  if (result.left.length > 0 || blocking(failed).length > 0) {
    saveState(home, withoutFailed(result.next, state, failed))
    complain('some paths were left, so agent-setup stays installed: fix them and run remove again')
    return 1
  }
  removeSelf(home)
  say('removed; your earlier files are back, and backups are in ~/.local/state/agent-setup/backups')
  return 0
}

async function plugin([subcommand, name]) {
  if (subcommand === 'approve' && name) {
    await approve({ root, name })
    return 0
  }
  if (subcommand === 'check' && !name) {
    const problems = await checkPlugins({ root })
    for (const { plugin: who, why } of problems) complain(`${who}: ${why}`)
    if (problems.length === 0) say('plugins ok')
    return problems.length === 0 ? 0 : 1
  }
  if (subcommand === 'news' && name) {
    const built = readUnpacked(name)
    const news = await unseenReleases({ plugins: loadDefault(root).plugins, built, list: listReleases })
    for (const { name: who, tag } of news) say(`${who} ${shownVersion(who, tag)}`)
    return 0
  }
  complain('usage: agent-setup plugin approve <name> | plugin check | plugin news <folder>')
  return 1
}

// `build [version] [--out file] [--last folder]`, or null when the words are not that.
function buildWords(words) {
  const flags = { '--out': 'agent-setup.tgz', '--last': undefined }
  const rest = [...words]
  const version = rest[0]?.startsWith('--') === false ? rest.shift() : manifest.version
  while (rest.length > 0) {
    const [flag, value] = rest.splice(0, 2)
    if (!Object.hasOwn(flags, flag) || value === undefined || value.startsWith('--')) return null
    flags[flag] = value
  }
  return { version, out: flags['--out'], last: flags['--last'] }
}

async function buildBundle(words) {
  const asked = buildWords(words)
  if (!asked) {
    complain('usage: agent-setup build [version] [--out file] [--last folder]')
    return 1
  }
  await build({ root, ...asked, print: say })
  say(`built ${resolve(asked.out)}`)
  return 0
}

async function main(given) {
  if (process.platform === 'win32') {
    complain('agent-setup runs on macOS and Linux. On Windows, use WSL. Nothing is written.')
    return 1
  }
  const filesOnly = given.includes(FILES_ONLY)
  const words = given.filter((word) => word !== FILES_ONLY)
  const [command, ...rest] = words
  if ([undefined, 'check', 'update'].includes(command)) return setUp(words, { filesOnly })
  if (!filesOnly && command === 'plugin') return plugin(rest)
  if (!filesOnly && command === 'build') return buildBundle(rest)
  if (!filesOnly && command === 'remove') return remove()
  complain(`usage: agent-setup [update [version] | check] [${FILES_ONLY}] | remove`)
  return 1
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code
  },
  (error) => {
    complain(error instanceof ConfigError ? `the default config is wrong: ${error.message}` : `agent-setup failed: ${error.message}`)
    process.exitCode = 1
  },
)
