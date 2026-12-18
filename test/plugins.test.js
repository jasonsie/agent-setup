import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { keepEarlierClaims } from '../src/agents.js'
import { apply } from '../src/apply.js'
import { treeChecksum } from '../src/files.js'
import { plan } from '../src/plan.js'
import { keepEarlierPluginClaims } from '../src/plugins.js'
import { fakeAgents } from './fakeAgents.js'
import { makeDefault, makeDevice, put, runnable } from './helpers.js'

const group = (command, extra = {}) => ({ ...extra, hooks: [{ type: 'command', command }] })
const FLOW_HOOKS = { hooks: { PreToolUse: [group('~/.local/bin/tool hook pre || true', { matcher: 'Edit|Write|Bash' })], Stop: [group('~/.local/bin/tool hook stop || true')] } }
const HERDR = { hooks: [{ command: "bash '~/.codex/herdr-agent-state.sh' session", timeout: 10, type: 'command' }] }
const HAND = group('echo mine', { matcher: 'Bash' })
const ALL = ['claude-code', 'codex', 'pi', 'antigravity']

function wholePlugin(root, name, { command = 'tool', hooks = FLOW_HOOKS } = {}) {
  put(root, {
    [`plugins/${name}/.claude-plugin/plugin.json`]: JSON.stringify({ name, version: '1.0.0' }),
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
    `codex plugin marketplace add ${F}`, 'codex plugin add flow@flow-market',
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
  assert.deepEqual(withoutPi.result.warnings.filter((line) => /Pi is not installed \(no pi on PATH\).*: flow\./.test(line)).length, 1)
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
  assert.deepEqual(second.calls, [`codex plugin marketplace add ${one.folder('flow')}`, 'codex plugin add flow@flow-market', `agy plugin install ${one.folder('flow')}`])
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
