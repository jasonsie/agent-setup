import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { keepEarlierClaims } from '../src/agents.js'
import { apply } from '../src/apply.js'
import { treeChecksum } from '../src/files.js'
import { plan } from '../src/plan.js'
import { keepEarlierPluginClaims } from '../src/plugins.js'
import { fakeAgents } from './fakeAgents.js'
import { fakeClaude, makeDefault, makeDevice, put, runnable } from './helpers.js'

const group = (command, extra = {}) => ({ ...extra, hooks: [{ type: 'command', command }] })
const FLOW_HOOKS = { hooks: { PreToolUse: [group('~/.local/bin/tool hook pre || true', { matcher: 'Edit|Write|Bash' })], Stop: [group('~/.local/bin/tool hook stop || true')] } }
const HERDR = { hooks: [{ command: "bash '~/.codex/herdr-agent-state.sh' session", timeout: 10, type: 'command' }] }
const HAND = group('echo mine', { matcher: 'Bash' })
const ALL = ['claude-code', 'codex', 'pi', 'antigravity']

function wholePlugin(root, name, { command = 'tool', hooks = FLOW_HOOKS, needs = [] } = {}) {
  const dependencies = needs.map((other) => ({ name: other, marketplace: `${other}-market` }))
  put(root, {
    [`plugins/${name}/.claude-plugin/plugin.json`]: JSON.stringify({ name, version: '1.0.0', dependencies }),
    [`plugins/${name}/.claude-plugin/marketplace.json`]: JSON.stringify({ name: `${name}-market`, plugins: [{ name, source: './' }] }),
    [`plugins/${name}/bin/${command}`]: '#!/bin/sh\necho tool\n',
    [`plugins/${name}/bin/notes.txt`]: 'not a program\n',
    [`plugins/${name}/skills/a/SKILL.md`]: '# a',
    ...(hooks && { [`plugins/${name}/hooks/codex.json`]: JSON.stringify(hooks) }),
  })
  runnable(join(root, `plugins/${name}/bin/${command}`))
}

// A default with one skill of our own and the whole plugin `flow`.
function wholeDefault({ agents } = {}) {
  const { root, wanted } = makeDefault({ tutor: {} })
  wholePlugin(root, 'flow')
  wanted.plugins.flow = { source: 'github:x/flow', install: 'plugin', ...(agents && { agents }) }
  return { root, wanted }
}

function runCommand([program, ...args]) {
  const result = spawnSync(program, args, { encoding: 'utf8' })
  if (result.error || result.status !== 0) throw new Error(`${[program, ...args].join(' ')} failed: ${(result.error?.message ?? result.stderr).trim()}`)
}

// One run of the tool on a device: plan, apply, and the state it would save.
function device() {
  const { home, backups } = makeDevice()
  let runs = 0
  let state
  const planned = ({ wanted, root }, { agents, filesOnly, copy = 'c1' } = {}) => (
    plan({ wanted, root, home, state, backups: join(backups, String(++runs)), env: { PATH: agents?.bin ?? '' }, filesOnly, copy })
  )
  const run = (given, options) => {
    options?.agents?.forget()
    const result = planned(given, options)
    const { failed } = apply(result.changes, { home, run: runCommand })
    state = keepEarlierPluginClaims(keepEarlierClaims(result.next, state, failed), state, failed)
    return { result, failed, state, calls: options?.agents?.calls() ?? [] }
  }
  return { home, run, planned, at: (path) => join(home, path), folder: (name) => join(home, '.local/share/agent-setup/current/plugins', name) }
}

// A link is there, wherever it leads: in these tests `current` does not exist.
const isLink = (path) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false
const hooksOn = (one) => JSON.parse(readFileSync(one.at('.codex/hooks.json'), 'utf8')).hooks
const sumOf = (root, name) => treeChecksum(join(root, 'plugins', name))

test('an empty home with all four agents: each registers the plugin its own way, after every file is written', () => {
  const given = wholeDefault()
  const agents = fakeAgents()
  const one = device()
  const F = one.folder('flow')
  const first = one.run(given, { agents })
  assert.deepEqual(first.calls, [
    `claude plugin marketplace add ${F}`, 'claude plugin install flow@flow-market',
    // Cleared first: a name Codex holds from another source would be refused. On a fresh device it fails unseen.
    'codex plugin marketplace remove flow-market', `codex plugin marketplace add ${F}`, 'codex plugin add flow@flow-market',
    `pi install ${F}`,
    `agy plugin install ${F}`,
  ])
  assert.deepEqual(first.result.left, [])
  assert.deepEqual(first.failed, [])
  const kinds = first.result.changes.map((change) => change.do)
  assert.ok(kinds.indexOf('run') > kinds.lastIndexOf('write') && kinds.indexOf('run') > kinds.lastIndexOf('link'), kinds.join(' '))
  assert.equal(readlinkSync(one.at('.local/bin/tool')), join(F, 'bin/tool'))
  assert.ok(!isLink(one.at('.local/bin/notes.txt')), 'a file in bin/ that is not a program is no command')
  for (const skills of ['.claude/skills/a', '.agents/skills/a', '.gemini/config/skills/a']) assert.ok(!isLink(one.at(skills)), skills)
  assert.ok(isLink(one.at('.claude/skills/tutor')), 'a skill of our own is still linked')
  assert.deepEqual(hooksOn(one), FLOW_HOOKS.hooks)
  const sum = sumOf(given.root, 'flow')
  assert.deepEqual(first.state.plugins, { flow: { marketplace: 'flow-market', agents: { 'claude-code': sum, codex: `${sum} in c1`, pi: sum, antigravity: sum } } })
  const second = one.run(given, { agents })
  assert.deepEqual([second.result.changes, second.result.left, second.calls], [[], [], []])
  assert.deepEqual(second.state, first.state)
})

test('an agent that is not installed is named and nothing is left; once it is there, the next run registers', () => {
  const given = wholeDefault()
  const one = device()
  const withoutPi = one.run(given, { agents: fakeAgents(['claude', 'codex', 'agy']) })
  assert.deepEqual(withoutPi.result.left, [])
  assert.deepEqual(withoutPi.result.warnings.filter((line) => /^Pi: no pi on PATH, so these plugins are not registered or checked in it: flow\./.test(line)).length, 1)
  assert.ok(!('pi' in withoutPi.state.plugins.flow.agents))
  const agents = fakeAgents()
  const withPi = one.run(given, { agents })
  assert.deepEqual(withPi.calls, [`pi install ${one.folder('flow')}`])
  assert.deepEqual(one.run(given, { agents }).result.changes, [])
})

test('with no agent at all, the plugin is only named: nothing to run, nothing left', () => {
  const one = device()
  const result = one.planned(wholeDefault())
  assert.ok(!result.changes.some((change) => change.do === 'run'))
  assert.deepEqual(result.left, [])
  assert.equal(result.warnings.length, 4)
  assert.equal(result.next.plugins, undefined)
})

test('a command that fails: the rest is done, the state claims nothing for it, and the next run tries again', () => {
  const given = wholeDefault()
  const agents = fakeAgents()
  agents.failOn('agy', 'plugin install')
  agents.failOn('codex', 'plugin add')
  const one = device()
  const first = one.run(given, { agents })
  assert.deepEqual(first.failed.map(({ change }) => change.argv.slice(1).join(' ')), ['plugin add flow@flow-market', `plugin install ${one.folder('flow')}`])
  assert.deepEqual(Object.keys(first.state.plugins.flow.agents), ['claude-code', 'pi'])
  assert.ok(isLink(one.at('.local/bin/tool')), 'the files are in place all the same')
  agents.heal('agy')
  agents.heal('codex')
  const second = one.run(given, { agents })
  assert.deepEqual(second.calls, ['codex plugin marketplace remove flow-market', `codex plugin marketplace add ${one.folder('flow')}`, 'codex plugin add flow@flow-market', `agy plugin install ${one.folder('flow')}`])
  assert.deepEqual(Object.keys(second.state.plugins.flow.agents).sort(), [...ALL].sort())
})

test('a changed plugin is registered again where the agent keeps a copy; a new copy of the tool, in Codex alone', () => {
  const given = wholeDefault()
  const agents = fakeAgents()
  const one = device()
  const F = one.folder('flow')
  one.run(given, { agents })
  const codexAgain = ['codex plugin marketplace remove flow-market', `codex plugin marketplace add ${F}`, 'codex plugin add flow@flow-market']
  writeFileSync(join(given.root, 'plugins/flow/bin/tool'), '#!/bin/sh\necho changed\n')
  const changed = one.run(given, { agents })
  assert.deepEqual(changed.calls, [...codexAgain, `agy plugin install ${F}`])
  const sum = sumOf(given.root, 'flow')
  assert.deepEqual(changed.state.plugins.flow.agents, { 'claude-code': sum, codex: `${sum} in c1`, pi: sum, antigravity: sum })
  assert.deepEqual(one.planned(given, { agents, copy: undefined }).changes, [], 'a check names no copy and finds nothing to do')
  const copied = one.run(given, { agents, copy: 'c2' })
  assert.deepEqual(copied.calls, codexAgain)
  assert.equal(copied.state.plugins.flow.agents.codex, `${sum} in c2`)
  assert.deepEqual(one.run(given, { agents, copy: 'c2' }).calls, [])
})

test('registering again: clearing Codex\'s old folder may fail and is let go; a failed add is tried again', () => {
  const given = wholeDefault()
  const agents = fakeAgents()
  const one = device()
  one.run(given, { agents })
  agents.failOn('codex', 'marketplace remove')
  const cleared = one.run(given, { agents, copy: 'c2' })
  assert.deepEqual(cleared.failed.map(({ change }) => Boolean(change.letGo)), [true])
  assert.match(cleared.state.plugins.flow.agents.codex, / in c2$/)
  agents.failOn('codex', 'plugin add')
  const failed = one.run(given, { agents, copy: 'c3' })
  assert.match(failed.state.plugins.flow.agents.codex, / in c2$/, 'the claim it had before')
  agents.heal('codex')
  assert.equal(one.run(given, { agents, copy: 'c3' }).calls.length, 3)
})

test('a command name that is taken is left and named, and nothing is written through it', () => {
  const given = wholeDefault()
  wholePlugin(given.root, 'other', { hooks: null })
  wholePlugin(given.root, 'selfish', { command: 'agent-setup', hooks: null })
  given.wanted.plugins.other = { source: 'github:x/other', install: 'plugin' }
  given.wanted.plugins.selfish = { source: 'github:x/selfish', install: 'plugin' }
  const one = device()
  mkdirSync(one.at('.local/bin'), { recursive: true })
  const elsewhere = join(one.home, 'elsewhere')
  writeFileSync(elsewhere, 'the owner\'s own tool\n')
  symlinkSync(elsewhere, one.at('.local/bin/tool'))
  const agents = fakeAgents()
  const { result, calls } = one.run(given, { agents })
  const whyOf = (path) => result.left.filter((item) => item.path === one.at(path)).map((item) => item.why)
  assert.equal(whyOf('.local/bin/tool').length, 2)
  assert.match(whyOf('.local/bin/tool')[0], /command name tool of plugin other is taken by plugin flow/)
  assert.match(whyOf('.local/bin/tool')[1], /a link we did not make is there/)
  assert.match(whyOf('.local/bin/agent-setup')[0], /selfish.*this tool's own/)
  assert.equal(readlinkSync(one.at('.local/bin/tool')), elsewhere)
  assert.equal(readFileSync(elsewhere, 'utf8'), 'the owner\'s own tool\n')
  assert.ok(calls.includes('claude plugin install flow@flow-market'), 'the plugin is registered all the same')
})

test('Codex\'s hook file with entries of others: they keep their place, ours go last, and a backup is kept', () => {
  const given = wholeDefault()
  const one = device()
  put(one.home, { '.codex/hooks.json': JSON.stringify({ hooks: { SessionStart: [HERDR], PreToolUse: [HAND], Stop: [HAND, HERDR] } }, null, 2) + '\n' })
  const { result } = one.run(given, { agents: fakeAgents() })
  assert.deepEqual(hooksOn(one), { SessionStart: [HERDR], PreToolUse: [HAND, ...FLOW_HOOKS.hooks.PreToolUse], Stop: [HAND, HERDR, ...FLOW_HOOKS.hooks.Stop] })
  const write = result.changes.find((change) => change.path === one.at('.codex/hooks.json'))
  assert.deepEqual(JSON.parse(readFileSync(write.backup, 'utf8')).hooks.Stop, [HAND, HERDR])
  assert.equal(write.asks, false)
})

test('a hook file that is not valid JSON is left byte for byte and named, and the rest is done', () => {
  const given = wholeDefault()
  const one = device()
  put(one.home, { '.codex/hooks.json': '{ "hooks": nope' })
  const agents = fakeAgents()
  const { result, state, calls } = one.run(given, { agents })
  assert.equal(readFileSync(one.at('.codex/hooks.json'), 'utf8'), '{ "hooks": nope')
  assert.deepEqual(result.left.map((item) => [item.path, /not valid JSON; left as it is/.test(item.why)]), [[one.at('.codex/hooks.json'), true]])
  assert.equal(state.codexHooks, undefined)
  assert.equal(calls.length, 7)
  assert.ok(isLink(one.at('.local/bin/tool')))
})

test('a plugin that leaves the default is unregistered; its command and hooks go, and others\' hooks stay', () => {
  const given = wholeDefault()
  const agents = fakeAgents()
  const one = device()
  const F = one.folder('flow')
  put(one.home, { '.codex/hooks.json': JSON.stringify({ hooks: { SessionStart: [HERDR] } }, null, 2) + '\n' })
  one.run(given, { agents })
  delete given.wanted.plugins.flow
  agents.failOn('pi', 'remove')
  const gone = one.run(given, { agents })
  assert.deepEqual(gone.calls, [
    'claude plugin uninstall flow@flow-market', 'claude plugin marketplace remove flow-market',
    'codex plugin remove flow@flow-market', 'codex plugin marketplace remove flow-market',
    `pi remove ${F}`,
    'agy plugin uninstall flow',
  ])
  assert.deepEqual(gone.failed.map(({ change }) => [change.plugin.app, change.letGo]), [['pi', true]])
  assert.ok(!isLink(one.at('.local/bin/tool')))
  assert.deepEqual(hooksOn(one), { SessionStart: [HERDR] })
  assert.equal(gone.state.plugins, undefined)
  assert.equal(gone.state.codexHooks, undefined)
  assert.deepEqual(one.run(given, { agents }).result.changes, [])
})

test('remove unregisters every plugin and takes away a hook file this tool made', () => {
  const given = wholeDefault()
  const agents = fakeAgents()
  const one = device()
  one.run(given, { agents })
  const removed = one.run({ wanted: null, root: given.root }, { agents })
  assert.equal(removed.calls.length, 6)
  assert.ok(!existsSync(one.at('.codex/hooks.json')))
  assert.ok(!isLink(one.at('.local/bin/tool')))
  assert.deepEqual(removed.result.left, [])
  assert.equal(removed.state.plugins, undefined)
})

test('a plugin limited to some agents is registered only there, and leaves an agent it is no longer for', () => {
  const given = wholeDefault({ agents: ALL })
  const agents = fakeAgents()
  const one = device()
  one.run(given, { agents })
  given.wanted.plugins.flow.agents = ['claude-code', 'antigravity']
  const narrowed = one.run(given, { agents })
  assert.deepEqual(narrowed.calls, ['codex plugin remove flow@flow-market', 'codex plugin marketplace remove flow-market', `pi remove ${one.folder('flow')}`])
  assert.deepEqual(Object.keys(narrowed.state.plugins.flow.agents), ['claude-code', 'antigravity'])
  assert.ok(!existsSync(one.at('.codex/hooks.json')), 'no Codex, no Codex hooks')
  const fresh = device()
  const only = fresh.run(wholeDefault({ agents: ['codex', 'pi'] }), { agents })
  assert.deepEqual(only.calls.map((line) => line.split(' ')[0]), ['codex', 'codex', 'codex', 'pi'])
  assert.deepEqual(only.result.warnings, [])
})

test('with filesOnly no command runs: links and the hook file are written, and what agents hold is left', () => {
  const given = wholeDefault()
  given.wanted.mcp = { context7: { command: 'npx', args: ['-y', 'context7'] } }
  const agents = fakeAgents()
  const fresh = device()
  const first = fresh.run(given, { agents, filesOnly: true })
  assert.deepEqual(first.calls, [])
  assert.ok(!first.result.changes.some((change) => change.do === 'run'))
  assert.deepEqual([first.result.left, first.result.warnings], [[], []])
  assert.ok(isLink(fresh.at('.local/bin/tool')))
  assert.deepEqual(hooksOn(fresh), FLOW_HOOKS.hooks)
  assert.deepEqual(JSON.parse(readFileSync(fresh.at('.claude.json'), 'utf8')).mcpServers.context7.command, 'npx')
  assert.equal(first.state.plugins, undefined)
  const registered = fresh.run(given, { agents })
  assert.ok(registered.calls.includes('claude plugin install flow@flow-market'), 'a later plain run registers')
  const again = fresh.run(given, { agents, filesOnly: true, copy: 'c9' })
  assert.deepEqual(again.calls, [])
  assert.deepEqual(again.state.plugins, registered.state.plugins)
  delete given.wanted.plugins.flow
  assert.deepEqual(fresh.run(given, { agents, filesOnly: true }).state.plugins, registered.state.plugins)
})

// The cloud runs --files-only on fresh containers only; on a device set up with claude's own command, the servers
// it registered are in the same file, so a files-only run finds them there and changes nothing.
test('with filesOnly, servers claude registered stay as they are, and stay claimed', () => {
  const { root, wanted } = makeDefault({ tutor: {} })
  wanted.mcp = { context7: { command: 'npx', args: ['-y', 'context7'] } }
  const { home, backups } = makeDevice()
  const claude = fakeClaude()
  const env = { PATH: `${claude.bin}:/usr/bin:/bin`, HOME: home }
  const run = (argv) => execFileSync(argv[0], argv.slice(1), { env, stdio: 'pipe' })
  const first = plan({ wanted, root, home, state: undefined, backups: join(backups, '1'), env })
  assert.ok(first.changes.some((change) => change.do === 'run' && change.argv.includes('mcp')))
  apply(first.changes, { home, run })
  const servers = () => JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8')).mcpServers
  const before = servers()
  const filesOnly = plan({ wanted, root, home, state: first.next, backups: join(backups, '2'), env, filesOnly: true })
  assert.deepEqual([filesOnly.changes, filesOnly.left], [[], []])
  assert.deepEqual(filesOnly.next.mcp, first.next.mcp)
  assert.deepEqual(servers(), before)
})

test('a plugin that cannot be read from the copy keeps what the device holds for it', () => {
  const given = wholeDefault()
  const agents = fakeAgents()
  const one = device()
  const first = one.run(given, { agents })
  rmSync(join(given.root, 'plugins/flow/.claude-plugin/marketplace.json'))
  const broken = one.run(given, { agents })
  assert.deepEqual(broken.calls, [])
  assert.match(broken.result.left.find((item) => item.path === join(given.root, 'plugins/flow')).why, /flow cannot be registered.*marketplace\.json/)
  assert.deepEqual(broken.state.plugins, first.state.plugins)
  assert.deepEqual(hooksOn(one), FLOW_HOOKS.hooks)
  rmSync(join(given.root, 'plugins/flow'), { recursive: true })
  const missing = one.run(given, { agents })
  assert.deepEqual(missing.calls, [])
  assert.deepEqual(missing.state.plugins, first.state.plugins)
  assert.deepEqual(hooksOn(one), FLOW_HOOKS.hooks)
  assert.ok(isLink(one.at('.local/bin/tool')))
})

test('a marketplace that changed its name is left under the old name and registered under the new', () => {
  const given = wholeDefault()
  const agents = fakeAgents(['claude'])
  const one = device()
  one.run(given, { agents })
  put(given.root, { 'plugins/flow/.claude-plugin/marketplace.json': JSON.stringify({ name: 'renamed', plugins: [{ name: 'flow', source: './' }] }) })
  const moved = one.run(given, { agents })
  assert.deepEqual(moved.calls, [
    'claude plugin uninstall flow@flow-market', 'claude plugin marketplace remove flow-market',
    `claude plugin marketplace add ${one.folder('flow')}`, 'claude plugin install flow@renamed',
  ])
  assert.equal(moved.state.plugins.flow.marketplace, 'renamed')
})

test('a plugin is registered after the plugins it depends on, and unregistered before them', () => {
  const { root, wanted } = makeDefault({ tutor: {} })
  wholePlugin(root, 'needy', { command: 'needy', hooks: null, needs: ['base'] })
  wholePlugin(root, 'base', { command: 'base', hooks: null, needs: ['needy'] })
  wholePlugin(root, 'last', { command: 'last', hooks: null, needs: ['gone'] })
  for (const name of ['needy', 'base', 'last']) wanted.plugins[name] = { source: `github:x/${name}`, install: 'plugin' }
  const agents = fakeAgents(['pi'])
  const one = device()
  const installs = (names) => names.map((name) => `pi install ${one.folder(name)}`)
  // needy and base name each other: the ring keeps the default's order from where it is entered.
  assert.deepEqual(one.run({ root, wanted }, { agents }).calls, installs(['base', 'needy', 'last']))
  assert.deepEqual(one.run({ root, wanted: null }, { agents }).calls, ['last', 'needy', 'base'].map((name) => `pi remove ${one.folder(name)}`))
})

test('a device with no whole plugin keeps a state without the new keys', () => {
  const { root, wanted } = makeDefault({ tutor: {} })
  const one = device()
  const { state } = one.run({ root, wanted }, { agents: fakeAgents() })
  assert.deepEqual(Object.keys(state), ['version', 'files', 'links', 'settings', 'mcp'])
})

test('an agent off PATH for a run keeps its claim: once back it registers afresh, and remove still lets it go', () => {
  const given = wholeDefault()
  const agents = fakeAgents()
  const withoutPi = fakeAgents(['claude', 'codex', 'agy'])
  const one = device()
  const F = one.folder('flow')
  one.run(given, { agents })
  const away = one.run(given, { agents: withoutPi })
  assert.equal(away.state.plugins.flow.agents.pi, '?flow-market')
  const back = one.run(given, { agents })
  // Registered again over what may be there: an uninstall would take the plugin's own data too.
  assert.deepEqual(back.calls, [`pi install ${F}`])
  assert.equal(back.state.plugins.flow.agents.pi, sumOf(given.root, 'flow'))
  given.wanted.plugins.flow.agents = ['claude-code', 'codex', 'antigravity']
  const narrowed = one.run(given, { agents: withoutPi })
  assert.ok(narrowed.result.warnings.some((line) => /^Pi: no pi on PATH, so these plugins are not unregistered from it: flow\./.test(line)), narrowed.result.warnings.join('\n'))
  assert.equal(narrowed.state.plugins.flow.agents.pi, '?flow-market')
  const removedAway = one.planned({ wanted: null, root: given.root }, { agents: withoutPi })
  assert.ok(removedAway.warnings.some((line) => /not unregistered from it: flow\. Unregister them by hand once it is back\./.test(line)), removedAway.warnings.join('\n'))
  const removed = one.run({ wanted: null, root: given.root }, { agents })
  assert.ok(removed.calls.includes(`pi remove ${F}`), removed.calls.join('\n'))
})

test('a dependency unread for one run keeps its place, so remove still lets its dependent go first', () => {
  const { root, wanted } = makeDefault({})
  wholePlugin(root, 'base', { command: 'base', hooks: null })
  wholePlugin(root, 'needy', { command: 'needy', hooks: null, needs: ['base'] })
  wanted.plugins.base = { source: 'github:x/base', install: 'plugin', agents: ['pi'] }
  wanted.plugins.needy = { source: 'github:x/needy', install: 'plugin', agents: ['pi'] }
  const agents = fakeAgents()
  const one = device()
  one.run({ root, wanted }, { agents })
  const manifest = join(root, 'plugins/base/.claude-plugin/marketplace.json')
  const kept = readFileSync(manifest, 'utf8')
  rmSync(manifest)
  one.run({ root, wanted }, { agents })
  writeFileSync(manifest, kept)
  assert.deepEqual(one.run({ root, wanted: null }, { agents }).calls, ['needy', 'base'].map((name) => `pi remove ${one.folder(name)}`))
})

test('a registration under a new marketplace name that fails is tried again from scratch', () => {
  const given = wholeDefault()
  const agents = fakeAgents(['claude'])
  const one = device()
  one.run(given, { agents })
  put(given.root, { 'plugins/flow/.claude-plugin/marketplace.json': JSON.stringify({ name: 'renamed', plugins: [{ name: 'flow', source: './' }] }) })
  agents.failOn('claude', 'plugin install')
  const failed = one.run(given, { agents })
  assert.equal(failed.failed.length, 1)
  assert.equal(failed.state.plugins.flow.agents['claude-code'], '?flow-market')
  agents.heal('claude')
  const again = one.run(given, { agents })
  assert.deepEqual(again.calls, [
    'claude plugin uninstall flow@flow-market', 'claude plugin marketplace remove flow-market',
    `claude plugin marketplace add ${one.folder('flow')}`, 'claude plugin install flow@renamed',
  ])
  assert.deepEqual(one.run(given, { agents }).calls, [])
})

test('a hook file of white space only is read as empty', () => {
  const { root, wanted } = makeDefault({})
  wholePlugin(root, 'quiet', { hooks: { hooks: {} } })
  wanted.plugins.quiet = { source: 'github:x/quiet', install: 'plugin' }
  const one = device()
  put(one.home, { '.codex/hooks.json': '\n' })
  assert.doesNotThrow(() => one.run({ root, wanted }, { agents: fakeAgents() }))
})

test('claims carried through a files-only run keep their order, so remove still lets dependents go first', () => {
  const { root, wanted } = makeDefault({})
  wholePlugin(root, 'base', { command: 'base', hooks: null })
  wholePlugin(root, 'needy', { command: 'needy', hooks: null, needs: ['base'] })
  wanted.plugins.base = { source: 'github:x/base', install: 'plugin', agents: ['pi'] }
  wanted.plugins.needy = { source: 'github:x/needy', install: 'plugin', agents: ['pi'] }
  const agents = fakeAgents()
  const one = device()
  one.run({ root, wanted }, { agents })
  const { wanted: without } = makeDefault({})
  one.run({ root, wanted: without }, { agents, filesOnly: true })
  assert.deepEqual(one.run({ root, wanted: null }, { agents }).calls, ['needy', 'base'].map((name) => `pi remove ${one.folder(name)}`))
})

test('a command name is never put over a file, an agent\'s command, or a name that differs only in case', () => {
  const given = wholeDefault()
  wholePlugin(given.root, 'shadow', { command: 'claude', hooks: null })
  wholePlugin(given.root, 'upper', { command: 'Tool', hooks: null })
  given.wanted.plugins.shadow = { source: 'github:x/shadow', install: 'plugin' }
  given.wanted.plugins.upper = { source: 'github:x/upper', install: 'plugin' }
  const one = device()
  put(one.home, { '.local/bin/tool': 'someone else\'s program\n' })
  const { result } = one.run(given, { agents: fakeAgents() })
  const why = (path) => result.left.find((item) => item.path === one.at(path))?.why
  assert.match(why('.local/bin/tool'), /a file we did not make is there/)
  assert.equal(readFileSync(one.at('.local/bin/tool'), 'utf8'), 'someone else\'s program\n')
  assert.match(why('.local/bin/claude'), /plugin shadow has a command named claude, which is an agent's/)
  assert.match(why('.local/bin/Tool'), /command name Tool of plugin upper is taken by plugin flow/)
})
