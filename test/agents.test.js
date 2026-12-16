import assert from 'node:assert/strict'
import { readFileSync, statSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from '../src/apply.js'
import { planAgents } from '../src/agents.js'
import { readKeys } from '../src/settings.js'
import { makeDevice, put } from './helpers.js'

const NONE = { settings: {}, mcp: {} }
const SETTINGS = {
  'claude-code': { model: 'opus' },
  codex: { approval_policy: 'on-request', model: 'gpt-6-luna' },
  pi: { defaultProvider: 'anthropic' },
  antigravity: { enableTerminalSandbox: true },
}
const run = () => {}
const read = (home, path) => readFileSync(join(home, path), 'utf8')
const planFor = (home, backups, wanted, state = NONE, env = {}) => planAgents({ wanted, home, state, env, backups })
const settingsOnly = (settings) => ({ settings, mcp: {} })

test('Codex keeps its [tui] table; a differing approval_policy and model take the default\'s values', () => {
  const { home, backups } = makeDevice()
  put(home, { '.codex/config.toml': 'approval_policy = "never"\nmodel = "other"\n\n[tui]\ntheme = "dark"\n' })
  const part = planFor(home, backups, settingsOnly(SETTINGS))
  apply(part.changes, { home, run })
  const live = JSON.parse(JSON.stringify(readKeys(read(home, '.codex/config.toml'), 'toml')))
  assert.deepEqual(live, { approval_policy: 'on-request', model: 'gpt-6-luna', tui: { theme: 'dark' } })
  assert.match(read(home, '.codex/config.toml'), /\[tui\]\ntheme = "dark"/)
})

test('no agent installed: all 4 settings files are written, private, with no question', () => {
  const { home, backups } = makeDevice()
  const part = planFor(home, backups, settingsOnly(SETTINGS))
  assert.deepEqual(part.changes.map((c) => c.path.slice(home.length + 1)).sort(),
    ['.claude/settings.json', '.codex/config.toml', '.gemini/antigravity-cli/settings.json', '.pi/agent/settings.json'])
  assert.ok(part.changes.every((c) => c.do === 'write' && c.asks === false && c.mode === 0o600 && !c.backup))
  apply(part.changes, { home, run })
  assert.equal(statSync(join(home, '.pi/agent/settings.json')).mode & 0o777, 0o600)
  assert.deepEqual(readKeys(read(home, '.pi/agent/settings.json'), 'json'), { defaultProvider: 'anthropic' })
})

test('an existing file keeps its mode and is backed up before the write', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/settings.json': '{"model":"sonnet","theme":"dark"}\n' })
  const [change] = planFor(home, backups, settingsOnly({ 'claude-code': { model: 'opus' } })).changes
  assert.equal(change.backup, join(backups, '.claude/settings.json'))
  assert.equal(change.mode, statSync(join(home, '.claude/settings.json')).mode & 0o777)
  apply([change], { home, run })
  assert.equal(readFileSync(join(backups, '.claude/settings.json'), 'utf8'), '{"model":"sonnet","theme":"dark"}\n')
  assert.deepEqual(readKeys(read(home, '.claude/settings.json'), 'json'), { model: 'opus', theme: 'dark' })
})

test('an object value keeps the fields the agent added', () => {
  const { home, backups } = makeDevice()
  put(home, { '.pi/agent/settings.json': '{"packages":{"a":1,"b":2}}' })
  const part = planFor(home, backups, settingsOnly({ pi: { packages: { a: 9 } } }))
  apply(part.changes, { home, run })
  assert.deepEqual(readKeys(read(home, '.pi/agent/settings.json'), 'json'), { packages: { a: 9, b: 2 } })
})

test('a settings file with comments is left byte for byte, named, and the other agents are done', () => {
  const { home, backups } = makeDevice()
  const commented = '{\n  // my model\n  "model": "sonnet"\n}\n'
  put(home, { '.claude/settings.json': commented })
  const part = planFor(home, backups, settingsOnly(SETTINGS))
  apply(part.changes, { home, run })
  assert.equal(read(home, '.claude/settings.json'), commented)
  assert.equal(part.left.length, 1)
  assert.equal(part.left[0].path, join(home, '.claude/settings.json'))
  assert.equal(part.changes.length, 3)
  assert.deepEqual(part.warnings, [])
})

test('a left file carries its earlier state, so the next run tries again', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/settings.json': '{ // broken\n}' })
  const state = { settings: { 'claude-code': { path: '.claude/settings.json', format: 'json', keys: { model: 'opus' } } }, mcp: {} }
  const part = planFor(home, backups, settingsOnly(SETTINGS), state)
  assert.deepEqual(part.state.settings['claude-code'], state.settings['claude-code'])
})

test('a link at or above a settings file leaves it alone', () => {
  const { home, backups } = makeDevice()
  put(home, { 'elsewhere/real.json': '{}' })
  put(home, { '.codex/x': '' })
  symlinkSync(join(home, 'elsewhere/real.json'), join(home, '.pi'))
  const part = planFor(home, backups, settingsOnly(SETTINGS))
  assert.ok(part.left.some((entry) => entry.path === join(home, '.pi/agent/settings.json')))
  assert.equal(part.changes.length, 3)
})

test('a key set by the tool comes back to the earlier value when it leaves the default; one changed since stays', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/settings.json': '{"model":"sonnet","effortLevel":"low"}', '.pi/agent/settings.json': '{"defaultProvider":"x"}' })
  const wanted = settingsOnly({ 'claude-code': { model: 'opus', effortLevel: 'high', advisorModel: 'opus' }, pi: { defaultProvider: 'anthropic' } })
  const first = planFor(home, backups, wanted)
  apply(first.changes, { home, run })
  assert.deepEqual(first.state.settings['claude-code'].was, { model: 'sonnet', effortLevel: 'low' })
  assert.deepEqual(first.state.settings['claude-code'].keys, { model: 'opus', effortLevel: 'high', advisorModel: 'opus' })

  put(home, { '.claude/settings.json': '{"model":"opus","effortLevel":"max","advisorModel":"opus"}' })
  const second = planFor(home, join(backups, 'later'), settingsOnly({}), first.state)
  apply(second.changes, { home, run })
  assert.deepEqual(readKeys(read(home, '.claude/settings.json'), 'json'), { effortLevel: 'max', model: 'sonnet' })
  assert.deepEqual(readKeys(read(home, '.pi/agent/settings.json'), 'json'), { defaultProvider: 'x' })
  assert.equal(second.left.length, 1)
  assert.match(second.left[0].why, /effortLevel.*changed since agent-setup set it; left as it is/)
  assert.deepEqual(second.state, { settings: {}, mcp: {} })
})

test('a value the file already held is not claimed, and a second plan changes nothing', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/settings.json': '{"model":"opus"}' })
  const wanted = settingsOnly({ 'claude-code': { model: 'opus', effortLevel: 'high' } })
  const first = planFor(home, backups, wanted)
  assert.deepEqual(first.state.settings['claude-code'].keys, { effortLevel: 'high' })
  apply(first.changes, { home, run })
  const again = planFor(home, backups, wanted, first.state)
  assert.deepEqual(again.changes, [])
  assert.deepEqual(again.state, first.state)
})

test('a null default releases every claimed key', () => {
  const { home, backups } = makeDevice()
  const first = planFor(home, backups, settingsOnly(SETTINGS))
  apply(first.changes, { home, run })
  const second = planFor(home, backups, null, first.state)
  assert.equal(second.changes.length, 4)
  apply(second.changes, { home, run })
  assert.deepEqual(readKeys(read(home, '.pi/agent/settings.json'), 'json'), {})
})

test('CODEX_HOME pointing elsewhere is warned about; pointing at the home path is not', () => {
  const { home, backups } = makeDevice()
  const elsewhere = planFor(home, backups, settingsOnly({}), NONE, { CODEX_HOME: '/somewhere/codex' })
  assert.equal(elsewhere.warnings.length, 1)
  assert.match(elsewhere.warnings[0], /CODEX_HOME.*\/somewhere\/codex.*~\/\.codex/)
  const same = planFor(home, backups, settingsOnly({}), NONE, { CODEX_HOME: join(home, '.codex') + '/' })
  assert.deepEqual(same.warnings, [])
})
