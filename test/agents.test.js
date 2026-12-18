import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from '../src/apply.js'
import { keepEarlierClaims, planAgents } from '../src/agents.js'
import { plan } from '../src/plan.js'
import { readKeys } from '../src/settings.js'
import { fakeClaude, makeDefault, makeDevice, put, snapshot, tempFolder } from './helpers.js'

const NONE = { settings: {}, mcp: {} }
const SETTINGS = {
  'claude-code': { model: 'opus' },
  codex: { approval_policy: 'on-request', model: 'gpt-6-luna' },
  pi: { defaultProvider: 'anthropic' },
  antigravity: { enableTerminalSandbox: true },
}
const run = () => {}
const plain = (data) => JSON.parse(JSON.stringify(data))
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

const TUI = { status_line: ['current-dir', 'git-branch'], pet: 'disabled' }

test('Codex [tui] with a sub-table: status_line and pet are set in [tui], the sub-table is untouched', () => {
  const { home, backups } = makeDevice()
  const before = 'model = "x"\n\n[tui]\ntheme = "dark"\n\n[tui.model_availability_nux]\n"gpt-6" = 2\n'
  put(home, { '.codex/config.toml': before })
  const part = planFor(home, backups, settingsOnly({ codex: { tui: TUI } }))
  apply(part.changes, { home, run })
  const text = read(home, '.codex/config.toml')
  assert.ok(text.includes('[tui.model_availability_nux]\n"gpt-6" = 2\n'))
  assert.deepEqual(plain(readKeys(text, 'toml')), {
    model: 'x', tui: { theme: 'dark', ...TUI, model_availability_nux: { 'gpt-6': 2 } },
  })
  assert.deepEqual(planFor(home, backups, settingsOnly({ codex: { tui: TUI } }), part.state).changes, [])
})

test('an object value is written field by field: held fields are not edited, a missing key is written whole', () => {
  const { home, backups } = makeDevice()
  put(home, { '.pi/agent/settings.json': '{"compaction":{"enabled":false,"keep":3}}' })
  const wanted = settingsOnly({ pi: { compaction: { enabled: false, reserve: 9 }, markdown: { mermaid: 'streaming' } } })
  const part = planFor(home, backups, wanted)
  apply(part.changes, { home, run })
  assert.deepEqual(readKeys(read(home, '.pi/agent/settings.json'), 'json'), {
    compaction: { enabled: false, keep: 3, reserve: 9 }, markdown: { mermaid: 'streaming' },
  })
})

test('enabledPlugins keeps the device\'s entries and gains ours', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/settings.json': '{"enabledPlugins":{"mine@other":true}}' })
  const part = planFor(home, backups, settingsOnly({ 'claude-code': { enabledPlugins: { 'vercel@claude-plugins-official': true } } }))
  apply(part.changes, { home, run })
  assert.deepEqual(readKeys(read(home, '.claude/settings.json'), 'json'), {
    enabledPlugins: { 'mine@other': true, 'vercel@claude-plugins-official': true },
  })
})

test('Pi\'s enabledModels is replaced whole: it is not a growing list', () => {
  const { home, backups } = makeDevice()
  put(home, { '.pi/agent/settings.json': '{"enabledModels":["mine","a"]}' })
  const part = planFor(home, backups, settingsOnly({ pi: { enabledModels: ['a', 'b'] } }))
  apply(part.changes, { home, run })
  assert.deepEqual(readKeys(read(home, '.pi/agent/settings.json'), 'json'), { enabledModels: ['a', 'b'] })
})

const allowOf = (home) => readKeys(read(home, '.claude/settings.json'), 'json').permissions.allow
const allowing = (...allow) => settingsOnly({ 'claude-code': { permissions: { defaultMode: 'auto', allow } } })

test('Claude\'s allow list keeps the device\'s rule and gains ours; a second run plans nothing', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/settings.json': '{"permissions":{"allow":["Mine","A"]}}' })
  const first = planFor(home, backups, allowing('A', 'B', 'C'))
  apply(first.changes, { home, run })
  assert.deepEqual(allowOf(home), ['Mine', 'A', 'B', 'C'])
  assert.deepEqual(first.state.settings['claude-code'].keys.permissions, { defaultMode: 'auto', allow: ['B', 'C'] })
  assert.deepEqual(planFor(home, backups, allowing('A', 'B', 'C'), first.state).changes, [])
})

test('an allow list that is absent is written whole, and then every rule is ours', () => {
  const { home, backups } = makeDevice()
  const first = planFor(home, backups, allowing('A', 'B'))
  apply(first.changes, { home, run })
  assert.deepEqual(allowOf(home), ['A', 'B'])
  assert.deepEqual(first.state.settings['claude-code'].keys.permissions.allow, ['A', 'B'])
  assert.deepEqual(planFor(home, backups, allowing('A', 'B'), first.state).changes, [])
})

test('a rule the device added after our run stays, and a rule that left the default goes only if we added it', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/settings.json': '{"permissions":{"allow":["A"]}}' })
  const first = planFor(home, backups, allowing('A', 'B', 'C'))
  apply(first.changes, { home, run })
  put(home, { '.claude/settings.json': JSON.stringify({ permissions: { defaultMode: 'auto', allow: ['A', 'Mine', 'B', 'C'] } }) })
  const second = planFor(home, join(backups, 'later'), allowing('B'), first.state)
  apply(second.changes, { home, run })
  // A was the device's before we came, so it stays; C was ours and goes
  assert.deepEqual(allowOf(home), ['A', 'Mine', 'B'])
  assert.deepEqual(second.state.settings['claude-code'].keys.permissions.allow, ['B'])
  assert.deepEqual(second.left, [])
  assert.deepEqual(planFor(home, backups, allowing('B'), second.state).changes, [])
})

test('a rule the device took away is added again, and then claimed', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/settings.json': '{"permissions":{"allow":["A"]}}' })
  const first = planFor(home, backups, allowing('A', 'B'))
  apply(first.changes, { home, run })
  put(home, { '.claude/settings.json': '{"permissions":{"defaultMode":"auto","allow":["A"]}}' })
  const second = planFor(home, join(backups, 'later'), allowing('A', 'B'), first.state)
  apply(second.changes, { home, run })
  assert.deepEqual(allowOf(home), ['A', 'B'])
})

test('a key that leaves the default gives back only our rules; the device\'s stay', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/settings.json': '{"permissions":{"allow":["Mine"]}}' })
  const first = planFor(home, backups, allowing('A', 'B'))
  apply(first.changes, { home, run })
  put(home, { '.claude/settings.json': JSON.stringify({ permissions: { defaultMode: 'auto', allow: ['Mine', 'A', 'B', 'Later'] } }) })
  const second = planFor(home, join(backups, 'later'), settingsOnly({}), first.state)
  apply(second.changes, { home, run })
  assert.deepEqual(readKeys(read(home, '.claude/settings.json'), 'json'), { permissions: { allow: ['Mine', 'Later'] } })
  assert.deepEqual(second.left, [])
  assert.deepEqual(second.state, { settings: {}, mcp: {} })
})

test('a key we created whole leaves no empty object behind once the device has added nothing', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/settings.json': '{"model":"x"}' })
  const first = planFor(home, backups, allowing('A', 'B'))
  apply(first.changes, { home, run })
  const second = planFor(home, join(backups, 'later'), settingsOnly({}), first.state)
  apply(second.changes, { home, run })
  assert.deepEqual(readKeys(read(home, '.claude/settings.json'), 'json'), { model: 'x' })
})

test('a claim from before growing lists existed (the whole value) is given back by removing its members', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/settings.json': '{"permissions":{"defaultMode":"auto","allow":["A","B","Mine"]}}' })
  const version1 = {
    settings: { 'claude-code': { path: '.claude/settings.json', format: 'json', keys: { permissions: { defaultMode: 'auto', allow: ['A', 'B'] } } } },
    mcp: {},
  }
  const part = planFor(home, backups, allowing('A'), version1)
  apply(part.changes, { home, run })
  assert.deepEqual(allowOf(home), ['A', 'Mine'])
  assert.deepEqual(part.state.settings['claude-code'].keys.permissions.allow, ['A'])
})

test('the list is only grown where the agent names it: Antigravity\'s allow list grows, Codex\'s does not', () => {
  const { home, backups } = makeDevice()
  put(home, { '.gemini/antigravity-cli/settings.json': '{"permissions":{"allow":["mine"]}}', '.codex/config.toml': 'tools = ["mine"]\n' })
  const part = planFor(home, backups, settingsOnly({ antigravity: { permissions: { allow: ['a'] } }, codex: { tools: ['a'] } }))
  apply(part.changes, { home, run })
  assert.deepEqual(readKeys(read(home, '.gemini/antigravity-cli/settings.json'), 'json'), { permissions: { allow: ['mine', 'a'] } })
  assert.deepEqual(plain(readKeys(read(home, '.codex/config.toml'), 'toml')), { tools: ['a'] })
})

const OVERRIDES = { 'anthropic-skills:pdf': 'off', 'anthropic-skills:docx': 'off' }
const overriding = (skillOverrides) => settingsOnly({ 'claude-code': { skillOverrides } })
const liveClaude = (home) => readKeys(read(home, '.claude/settings.json'), 'json')

test('keys created whole give back our fields once the device added its own', () => {
  const { home, backups } = makeDevice()
  const wanted = settingsOnly({ 'claude-code': { skillOverrides: OVERRIDES, enabledPlugins: { 'a@m': true } } })
  const first = planFor(home, backups, wanted)
  apply(first.changes, { home, run })
  put(home, { '.claude/settings.json': JSON.stringify({
    skillOverrides: { ...OVERRIDES, 'other:thing': 'off' }, enabledPlugins: { 'a@m': true, 'foo@x': true },
  }) })
  const second = planFor(home, join(backups, 'later'), settingsOnly({}), first.state)
  apply(second.changes, { home, run })
  assert.deepEqual(liveClaude(home), { skillOverrides: { 'other:thing': 'off' }, enabledPlugins: { 'foo@x': true } })
  assert.deepEqual(second.left, [])
})

test('a field the device changed is left and named; the other fields of the key still go back', () => {
  const { home, backups } = makeDevice()
  const first = planFor(home, backups, overriding(OVERRIDES))
  apply(first.changes, { home, run })
  put(home, { '.claude/settings.json': JSON.stringify({ skillOverrides: { 'anthropic-skills:pdf': 'on', 'anthropic-skills:docx': 'off' } }) })
  const second = planFor(home, join(backups, 'later'), settingsOnly({}), first.state)
  apply(second.changes, { home, run })
  assert.deepEqual(liveClaude(home), { skillOverrides: { 'anthropic-skills:pdf': 'on' } })
  assert.equal(second.left.length, 1)
  assert.match(second.left[0].why, /skillOverrides\.anthropic-skills:pdf: changed since agent-setup set it/)
})

test('a field that leaves the default while its key stays is given back; the device\'s fields stay', () => {
  const { home, backups } = makeDevice()
  const first = planFor(home, backups, overriding(OVERRIDES))
  apply(first.changes, { home, run })
  put(home, { '.claude/settings.json': JSON.stringify({ skillOverrides: { ...OVERRIDES, 'other:thing': 'off' } }) })
  const second = planFor(home, join(backups, 'later'), overriding({ 'anthropic-skills:docx': 'off' }), first.state)
  apply(second.changes, { home, run })
  assert.deepEqual(liveClaude(home), { skillOverrides: { 'anthropic-skills:docx': 'off', 'other:thing': 'off' } })
  assert.deepEqual(second.left, [])
  assert.deepEqual(second.state.settings['claude-code'].keys, { skillOverrides: { 'anthropic-skills:docx': 'off' } })
  assert.deepEqual(planFor(home, backups, overriding({ 'anthropic-skills:docx': 'off' }), second.state).changes, [])
})

test('an enabledPlugins entry that leaves the default goes back to what the device had', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/settings.json': '{"enabledPlugins":{"a@m":false}}' })
  const first = planFor(home, backups, withPlugins({ 'a@m': true, 'b@m': true }))
  apply(first.changes, { home, run })
  const second = planFor(home, join(backups, 'later'), withPlugins({ 'b@m': true }), first.state)
  apply(second.changes, { home, run })
  assert.deepEqual(liveClaude(home), { enabledPlugins: { 'a@m': false, 'b@m': true } })
})

test('the allow field leaving the default, with defaultMode staying, removes only our rules', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/settings.json': '{"permissions":{"allow":["Mine"]}}' })
  const first = planFor(home, backups, allowing('A', 'B'))
  apply(first.changes, { home, run })
  const second = planFor(home, join(backups, 'later'), settingsOnly({ 'claude-code': { permissions: { defaultMode: 'auto' } } }), first.state)
  apply(second.changes, { home, run })
  assert.deepEqual(liveClaude(home), { permissions: { defaultMode: 'auto', allow: ['Mine'] } })
  assert.deepEqual(second.state.settings['claude-code'].keys, { permissions: { defaultMode: 'auto' } })
})

test('a growing field that was not a list before comes back as it was', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/settings.json': '{"permissions":{"allow":"Mine"}}' })
  const first = planFor(home, backups, allowing('A'))
  apply(first.changes, { home, run })
  const second = planFor(home, join(backups, 'later'), settingsOnly({}), first.state)
  apply(second.changes, { home, run })
  assert.deepEqual(liveClaude(home), { permissions: { allow: 'Mine' } })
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
  const second = planFor(home, join(backups, 'later'), null, first.state)
  assert.equal(second.changes.length, 4)
  apply(second.changes, { home, run })
  assert.ok(!existsSync(join(home, '.pi/agent/settings.json')))
})

test('CODEX_HOME pointing elsewhere is warned about; pointing at the home path is not', () => {
  const { home, backups } = makeDevice()
  const elsewhere = planFor(home, backups, settingsOnly({}), NONE, { CODEX_HOME: '/somewhere/codex' })
  assert.equal(elsewhere.warnings.length, 1)
  assert.match(elsewhere.warnings[0], /CODEX_HOME.*\/somewhere\/codex.*~\/\.codex/)
  const same = planFor(home, backups, settingsOnly({}), NONE, { CODEX_HOME: join(home, '.codex') + '/' })
  assert.deepEqual(same.warnings, [])
})

// Ledger 146: a TOML table has no prototype, which isDeepStrictEqual counts as a difference.
test('a Codex table key that leaves the default is given back, not left', () => {
  const { home, backups } = makeDevice()
  const first = planFor(home, backups, settingsOnly({ codex: { tui: { theme: 'dark' } } }))
  apply(first.changes, { home, run })
  const second = planFor(home, join(backups, 'later'), settingsOnly({}), first.state)
  assert.deepEqual(second.left, [])
  apply(second.changes, { home, run })
  assert.ok(!existsSync(join(home, '.codex/config.toml')))
})

const CONTEXT7 = { command: 'npx', args: ['-y', '@upstash/context7-mcp'] }
const withServer = (settings = {}) => ({ settings, mcp: { context7: CONTEXT7 } })

// The shared fake `claude`, on a PATH whose first folder is missing, run with this home and any extra variables.
function claudeFor(home, extra = {}, options = {}) {
  const fake = fakeClaude(options)
  const env = { PATH: `${join(fake.bin, 'missing')}:${fake.bin}:/usr/bin:/bin`, HOME: home, ...extra }
  return { ...fake, env, run: (argv) => execFileSync(argv[0], argv.slice(1), { env, stdio: 'pipe' }) }
}

test('no agent installed: all 4 server entries are written, Claude Code\'s into ~/.claude.json', () => {
  const { home, backups } = makeDevice()
  const part = planFor(home, backups, withServer())
  apply(part.changes, { home, run })
  for (const path of ['.claude.json', '.pi/agent/mcp.json', '.gemini/config/mcp_config.json']) {
    assert.deepEqual(readKeys(read(home, path), 'json'), { mcpServers: { context7: CONTEXT7 } })
  }
  assert.deepEqual(plain(readKeys(read(home, '.codex/config.toml'), 'toml')), { mcp_servers: { context7: CONTEXT7 } })
  assert.deepEqual(part.state.mcp['claude-code'], { path: '.claude.json', servers: { context7: CONTEXT7 }, created: true })
})

test('Codex gets its keys and its server in one write', () => {
  const { home, backups } = makeDevice()
  const part = planFor(home, backups, withServer(SETTINGS))
  assert.equal(part.changes.filter((c) => c.path === join(home, '.codex/config.toml')).length, 1)
  apply(part.changes, { home, run })
  assert.deepEqual(plain(readKeys(read(home, '.codex/config.toml'), 'toml')),
    { approval_policy: 'on-request', model: 'gpt-6-luna', mcp_servers: { context7: CONTEXT7 } })
})

test('claude on PATH adds the server by its own command, and agent-setup does not write ~/.claude.json', () => {
  const { home, backups } = makeDevice()
  const { claude, env, calls, run: runClaude } = claudeFor(home)
  put(home, { '.claude.json': '{"numStartups": 3}' })
  const part = planFor(home, backups, withServer(), NONE, env)
  const runs = part.changes.filter((c) => c.do === 'run')
  assert.deepEqual(runs.map((c) => c.argv), [[claude, 'mcp', 'add', '-s', 'user', 'context7', '--', 'npx', '-y', '@upstash/context7-mcp']])
  assert.deepEqual(runs[0].undo, [claude, 'mcp', 'remove', '-s', 'user', 'context7'])
  assert.ok(runs.every((c) => c.asks === false && c.path === join(home, '.claude.json') && !('seen' in c)))
  assert.ok(part.changes.every((c) => c.path !== join(home, '.claude.json') || c.do === 'run'))
  apply(part.changes, { home, run: runClaude })
  assert.deepEqual(calls(), ['mcp add -s user context7 -- npx -y @upstash/context7-mcp'])
  assert.deepEqual(JSON.parse(read(home, '.claude.json')), { numStartups: 3, mcpServers: { context7: { type: 'stdio', ...CONTEXT7, env: {} } } })
  assert.deepEqual(part.state.mcp['claude-code'].servers, { context7: CONTEXT7 })
})

// I3: with CLAUDE_CONFIG_DIR set, `claude mcp` keeps its servers in that folder's .claude.json.
test('with CLAUDE_CONFIG_DIR set, claude\'s servers are read from that folder\'s .claude.json', () => {
  const { home, backups } = makeDevice()
  const folder = join(home, 'claude config')
  put(folder, { '.claude.json': JSON.stringify({ mcpServers: { context7: { type: 'stdio', ...CONTEXT7, env: {} } } }) })
  const { env } = claudeFor(home, { CLAUDE_CONFIG_DIR: folder })
  const part = planFor(home, backups, withServer(), NONE, env)
  assert.deepEqual(part.changes.filter((c) => c.path?.endsWith('.claude.json')), [])
})

test('with CLAUDE_CONFIG_DIR set, a second plan after claude added the server plans nothing for it', () => {
  const { home, backups } = makeDevice()
  const folder = join(home, 'claude config')
  const { env, run: runClaude } = claudeFor(home, { CLAUDE_CONFIG_DIR: folder })
  const first = planFor(home, backups, withServer(), NONE, env)
  apply(first.changes, { home, run: runClaude })
  assert.ok(existsSync(join(folder, '.claude.json')))
  const again = planFor(home, join(backups, 'later'), withServer(), first.state, env)
  assert.deepEqual(again.changes.filter((c) => c.do === 'run'), [])
  assert.deepEqual(again.state.mcp['claude-code'], first.state.mcp['claude-code'])
})

test('a context7 with other arguments, not ours, is left with a warning and exit code stays 0', () => {
  const { home, backups } = makeDevice()
  const theirs = '{"mcpServers":{"context7":{"command":"npx","args":["-y","other"]}}}'
  put(home, { '.pi/agent/mcp.json': theirs })
  const part = planFor(home, backups, withServer())
  apply(part.changes, { home, run })
  assert.equal(read(home, '.pi/agent/mcp.json'), theirs)
  assert.equal(part.warnings.length, 1)
  assert.match(part.warnings[0], /Pi.*context7.*mcp\.json.*left as it is/)
  assert.deepEqual(part.left, [])
  assert.equal(part.state.mcp.pi, undefined)
})

test('a server we wrote that changed since, though still in the default, is warned about and its claim dropped', () => {
  const { home, backups } = makeDevice()
  const edited = '{"mcpServers":{"context7":{"command":"npx","args":["mine"]}}}'
  put(home, { '.pi/agent/mcp.json': edited })
  const state = { settings: {}, mcp: { pi: { path: '.pi/agent/mcp.json', servers: { context7: CONTEXT7 } } } }
  const part = planFor(home, backups, withServer(), state)
  assert.ok(!part.changes.some((c) => c.path === join(home, '.pi/agent/mcp.json')))
  assert.equal(part.warnings.length, 1)
  assert.deepEqual(part.left, [])
  assert.equal(part.state.mcp.pi, undefined)
})

test('a write says which agents and what it changes', () => {
  const { home, backups } = makeDevice()
  const whys = Object.fromEntries(planFor(home, backups, withServer(SETTINGS)).changes.map((c) => [c.path.slice(home.length + 1), c.why]))
  assert.equal(whys['.codex/config.toml'], 'settings and MCP servers for Codex')
  assert.equal(whys['.pi/agent/mcp.json'], 'MCP servers for Pi')
  assert.equal(whys['.pi/agent/settings.json'], 'settings for Pi')
})

test('a server leaving the default is removed when it is still ours, and left when changed since', () => {
  const { home, backups } = makeDevice()
  const first = planFor(home, backups, withServer())
  apply(first.changes, { home, run })
  put(home, { '.pi/agent/mcp.json': '{"mcpServers":{"context7":{"command":"npx","args":["changed"]}}}' })
  const second = planFor(home, join(backups, 'later'), { settings: {}, mcp: {} }, first.state)
  apply(second.changes, { home, run })
  assert.ok(!existsSync(join(home, '.claude.json')))
  assert.ok(!existsSync(join(home, '.codex/config.toml')))
  assert.match(read(home, '.pi/agent/mcp.json'), /changed/)
  assert.equal(second.left.length, 1)
  assert.match(second.left[0].why, /context7.*changed since agent-setup wrote it; left as it is/)
  assert.deepEqual(second.state, { settings: {}, mcp: {} })
})

test('with claude on PATH a server leaving the default is removed by its command, whose undo adds it back', () => {
  const { home, backups } = makeDevice()
  const { claude, env, calls, run: runClaude } = claudeFor(home)
  put(home, { '.claude.json': JSON.stringify({ mcpServers: { context7: CONTEXT7 } }) })
  const state = { settings: {}, mcp: { 'claude-code': { path: '.claude.json', servers: { context7: CONTEXT7 } } } }
  const part = planFor(home, backups, { settings: {}, mcp: {} }, state, env)
  const [remove] = part.changes
  assert.deepEqual(remove.argv, [claude, 'mcp', 'remove', '-s', 'user', 'context7'])
  assert.deepEqual(remove.undo, [claude, 'mcp', 'add', '-s', 'user', 'context7', '--', 'npx', '-y', '@upstash/context7-mcp'])
  apply(part.changes, { home, run: runClaude })
  assert.deepEqual(calls(), ['mcp remove -s user context7'])
  assert.equal(part.state.mcp['claude-code'], undefined)
})

test('each run change names its agent and server, so a failed one can be traced to its claim', () => {
  const { home, backups } = makeDevice()
  const { env } = claudeFor(home)
  const [add] = planFor(home, backups, withServer(), NONE, env).changes.filter((c) => c.do === 'run')
  assert.deepEqual(add.server, { app: 'claude-code', name: 'context7' })
})

test('a server whose command failed keeps the claim it had before the run, or none', () => {
  const failedOn = (name) => ({ change: { do: 'run', server: { app: 'claude-code', name } } })
  const earlier = { settings: {}, mcp: { 'claude-code': { path: '.claude.json', servers: { old: CONTEXT7 } } } }
  const next = { settings: {}, mcp: { 'claude-code': { path: '.claude.json', servers: { context7: CONTEXT7 } } } }
  assert.deepEqual(keepEarlierClaims(next, earlier, [failedOn('context7'), failedOn('old')]), earlier)
  assert.deepEqual(keepEarlierClaims(next, null, [failedOn('context7')]), { settings: {}, mcp: {} })
  assert.deepEqual(keepEarlierClaims({ settings: {}, mcp: {} }, earlier, [failedOn('old')]), earlier)
  assert.deepEqual(next.mcp['claude-code'].servers, { context7: CONTEXT7 })
})

test('a changed default for a server we wrote replaces it: remove then add through the command, merged in a file', () => {
  const { home, backups } = makeDevice()
  const { claude, env } = claudeFor(home)
  const moved = { command: 'npx', args: ['-y', 'context7@2'] }
  put(home, { '.claude.json': JSON.stringify({ mcpServers: { context7: CONTEXT7 } }),
    '.pi/agent/mcp.json': JSON.stringify({ mcpServers: { context7: { type: 'stdio', ...CONTEXT7, env: {} } } }) })
  const state = { settings: {}, mcp: {
    'claude-code': { path: '.claude.json', servers: { context7: CONTEXT7 } },
    pi: { path: '.pi/agent/mcp.json', servers: { context7: CONTEXT7 } },
  } }
  const part = planFor(home, backups, { settings: {}, mcp: { context7: moved } }, state, env)
  const runs = part.changes.filter((c) => c.do === 'run')
  assert.deepEqual(runs.map((c) => c.argv.slice(1, 4).join(' ')), ['mcp remove -s', 'mcp add -s'])
  assert.deepEqual(runs[0].undo, [claude, 'mcp', 'add', '-s', 'user', 'context7', '--', 'npx', '-y', '@upstash/context7-mcp'])
  assert.deepEqual(runs[1].undo, [claude, 'mcp', 'remove', '-s', 'user', 'context7'])
  apply(part.changes, { home, run })
  assert.deepEqual(readKeys(read(home, '.pi/agent/mcp.json'), 'json'), { mcpServers: { context7: { type: 'stdio', ...moved, env: {} } } })
  assert.deepEqual(part.state.mcp.pi.servers, { context7: moved })
})

test('after apply, planning again with claude absent makes no agent changes', () => {
  const { home, backups } = makeDevice()
  const wanted = withServer(SETTINGS)
  const first = planFor(home, backups, wanted)
  apply(first.changes, { home, run })
  const again = planFor(home, join(backups, 'later'), wanted, first.state)
  assert.deepEqual(again.changes, [])
  assert.deepEqual(again.left, [])
  assert.deepEqual(again.state, first.state)
})

test('a server already there and equal is not claimed', () => {
  const { home, backups } = makeDevice()
  put(home, { '.pi/agent/mcp.json': JSON.stringify({ mcpServers: { context7: CONTEXT7 } }) })
  const part = planFor(home, backups, withServer())
  assert.equal(part.state.mcp.pi, undefined)
  assert.ok(part.state.mcp.antigravity)
})

test('plan() adds the agents\' changes and state to the placement\'s, with env passed on', () => {
  const { root, wanted } = makeDefault({ tutor: {} })
  wanted.settings = SETTINGS
  wanted.mcp = { context7: CONTEXT7 }
  const { home, backups } = makeDevice()
  const { claude, env } = claudeFor(home)
  const result = plan({ wanted, root, home, state: { version: 1, files: {}, links: {}, settings: {}, mcp: {} }, backups, env })
  assert.ok(result.changes.some((c) => c.do === 'write' && c.path === join(home, '.claude/CLAUDE.md')))
  assert.ok(result.changes.some((c) => c.do === 'write' && c.path === join(home, '.pi/agent/settings.json')))
  assert.ok(result.changes.some((c) => c.do === 'run' && c.argv[0] === claude))
  assert.deepEqual(result.next.settings.pi.keys, SETTINGS.pi)
  assert.deepEqual(result.next.mcp.codex.servers, { context7: CONTEXT7 })
  assert.deepEqual(result.next.mcp['claude-code'].servers, { context7: CONTEXT7 })
})

test('plan() runs with no env: no claude is found and no folder variable is read', () => {
  const { root, wanted } = makeDefault()
  wanted.mcp = { context7: CONTEXT7 }
  const { home, backups } = makeDevice()
  const result = plan({ wanted, root, home, state: undefined, backups })
  assert.ok(!result.changes.some((c) => c.do === 'run'))
  assert.deepEqual(result.warnings, [])
})

test('CODEX_HOME elsewhere, and an AGENTS.override.md with content, each give a warning naming it', () => {
  const { root, wanted } = makeDefault()
  const { home, backups } = makeDevice()
  put(home, { '.codex/AGENTS.override.md': 'use other rules\n' })
  const { warnings } = plan({ wanted, root, home, state: undefined, backups, env: { CODEX_HOME: '/elsewhere/codex' } })
  assert.equal(warnings.length, 2)
  assert.ok(warnings.some((w) => /AGENTS\.override\.md/.test(w)))
  assert.ok(warnings.some((w) => /CODEX_HOME.*\/elsewhere\/codex/.test(w)))
})

test('a file whose agent has nothing wanted and nothing claimed is not read: no left, no warning', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/settings.json': '{ // comments\n}', '.pi/agent/mcp.json': 'not json' })
  symlinkSync(join(home, 'elsewhere'), join(home, '.gemini'))
  const part = planFor(home, backups, null)
  assert.deepEqual(part, { changes: [], left: [], warnings: [], state: { settings: {}, mcp: {} } })
})

test('with claude on PATH a linked ~/.claude.json is only read: the server goes through the command, nothing is left', () => {
  const { home, backups } = makeDevice()
  const { claude, env } = claudeFor(home)
  put(home, { 'dotfiles/claude.json': '{"numStartups": 3}' })
  symlinkSync(join(home, 'dotfiles/claude.json'), join(home, '.claude.json'))
  const part = planFor(home, backups, withServer(), NONE, env)
  assert.equal(part.left.filter((entry) => entry.path === join(home, '.claude.json')).length, 0)
  assert.deepEqual(part.changes.filter((c) => c.do === 'run').map((c) => c.argv[0]), [claude])
  assert.deepEqual(part.state.mcp['claude-code'].servers, { context7: CONTEXT7 })
})

test('without claude on PATH a linked ~/.claude.json is left, as any file we would write', () => {
  const { home, backups } = makeDevice()
  put(home, { 'dotfiles/claude.json': '{}' })
  symlinkSync(join(home, 'dotfiles/claude.json'), join(home, '.claude.json'))
  const part = planFor(home, backups, withServer())
  assert.ok(part.left.some((entry) => entry.path === join(home, '.claude.json')))
})

test('giving back an object key returns the fields we set and keeps the ones the device added', () => {
  const { home, backups } = makeDevice()
  put(home, { '.pi/agent/settings.json': '{"packages":{"a":1,"b":2}}' })
  const first = planFor(home, backups, settingsOnly({ pi: { packages: { a: 9, z: 5 } } }))
  apply(first.changes, { home, run })
  put(home, { '.pi/agent/settings.json': '{"packages":{"a":9,"b":2,"z":5,"c":3}}' })
  const second = planFor(home, join(backups, 'later'), settingsOnly({}), first.state)
  apply(second.changes, { home, run })
  assert.deepEqual(readKeys(read(home, '.pi/agent/settings.json'), 'json'), { packages: { a: 1, b: 2, c: 3 } })
  assert.deepEqual(second.left, [])
})

test('an object key we created whole gives back our fields and keeps the one the device added', () => {
  const { home, backups } = makeDevice()
  const first = planFor(home, backups, settingsOnly({ pi: { packages: { a: 9 } } }))
  apply(first.changes, { home, run })
  put(home, { '.pi/agent/settings.json': '{"packages":{"a":9,"c":3}}' })
  const second = planFor(home, join(backups, 'later'), settingsOnly({}), first.state)
  apply(second.changes, { home, run })
  assert.deepEqual(readKeys(read(home, '.pi/agent/settings.json'), 'json'), { packages: { c: 3 } })
  assert.deepEqual(second.left, [])
})

const claimedPi = { settings: {}, mcp: { pi: { path: '.pi/agent/mcp.json', servers: { context7: CONTEXT7 } } } }
const claimedClaude = { settings: {}, mcp: { 'claude-code': { path: '.claude.json', servers: { context7: CONTEXT7 } } } }
const withKey = { ...CONTEXT7, env: { CONTEXT7_API_KEY: 'k' } }

test('a server we wrote that gained a device field is left, not removed (file path)', () => {
  const { home, backups } = makeDevice()
  const text = JSON.stringify({ mcpServers: { context7: withKey } })
  put(home, { '.pi/agent/mcp.json': text })
  const part = planFor(home, backups, null, claimedPi)
  assert.deepEqual(part.changes, [])
  assert.equal(part.left.length, 1)
  assert.match(part.left[0].why, /context7.*changed since agent-setup wrote it/)
})

test('a server we wrote that gained a device field is left, not removed (claude path)', () => {
  const { home, backups } = makeDevice()
  const { env } = claudeFor(home)
  put(home, { '.claude.json': JSON.stringify({ mcpServers: { context7: withKey } }) })
  const part = planFor(home, backups, null, claimedClaude, env)
  assert.deepEqual(part.changes, [])
  assert.equal(part.left.length, 1)
})

test('a changed default does not replace a server that gained a device field; it warns and drops the claim', () => {
  const { home, backups } = makeDevice()
  const { env } = claudeFor(home)
  const moved = { command: 'npx', args: ['-y', 'context7@2'] }
  put(home, { '.claude.json': JSON.stringify({ mcpServers: { context7: withKey } }) })
  const part = planFor(home, backups, { settings: {}, mcp: { context7: moved } }, claimedClaude, env)
  assert.deepEqual(part.changes.filter((c) => c.do === 'run'), [])
  assert.equal(part.warnings.length, 1)
  assert.deepEqual(part.left, [])
  assert.equal(part.state.mcp['claude-code'], undefined)
})

test('type stdio and an empty env, as claude writes them, still count as ours', () => {
  const { home, backups } = makeDevice()
  const { claude, env } = claudeFor(home)
  put(home, { '.claude.json': JSON.stringify({ mcpServers: { context7: { type: 'stdio', ...CONTEXT7, env: {} } } }) })
  const part = planFor(home, backups, null, claimedClaude, env)
  assert.deepEqual(part.changes.map((c) => c.argv), [[claude, 'mcp', 'remove', '-s', 'user', 'context7']])
  assert.deepEqual(part.left, [])
})

test('a server with no args is added through claude as just its command', () => {
  const { home, backups } = makeDevice()
  const { claude, env } = claudeFor(home)
  const part = planFor(home, backups, { settings: {}, mcp: { solo: { command: 'solo-mcp' } } }, NONE, env)
  assert.deepEqual(part.left, [])
  assert.deepEqual(part.changes.filter((c) => c.do === 'run').map((c) => c.argv), [[claude, 'mcp', 'add', '-s', 'user', 'solo', '--', 'solo-mcp']])
})

test('a bug in the planner is not turned into a left file', () => {
  const { home, backups } = makeDevice()
  const bad = { settings: {}, mcp: { solo: { command: 'solo-mcp', args: 42 } } }
  assert.throws(() => planFor(home, backups, bad, NONE, claudeFor(home).env), TypeError)
})

test('giving everything back after a run that created every file leaves no file behind', () => {
  const { home, backups } = makeDevice()
  const first = planFor(home, backups, withServer(SETTINGS))
  apply(first.changes, { home, run })
  const second = planFor(home, join(backups, 'later'), null, first.state)
  assert.ok(second.changes.every((c) => c.do === 'remove' && c.asks === true && c.seen.startsWith('file:')))
  apply(second.changes, { home, run })
  assert.ok(Object.values(snapshot(home)).every((entry) => entry === 'dir'))
  assert.deepEqual(second.state, { settings: {}, mcp: {} })
})

test('Codex\'s shared file is removed only when both its keys and its server are given back', () => {
  const { home, backups } = makeDevice()
  const first = planFor(home, backups, withServer(SETTINGS))
  apply(first.changes, { home, run })
  const keysOnly = planFor(home, join(backups, 'a'), { settings: {}, mcp: { context7: CONTEXT7 } }, first.state)
  assert.ok(!keysOnly.changes.some((c) => c.path === join(home, '.codex/config.toml') && c.do === 'remove'))
  apply(keysOnly.changes, { home, run })
  assert.deepEqual(plain(readKeys(read(home, '.codex/config.toml'), 'toml')), { mcp_servers: { context7: CONTEXT7 } })
  const both = planFor(home, join(backups, 'b'), null, keysOnly.state)
  assert.ok(both.changes.some((c) => c.path === join(home, '.codex/config.toml') && c.do === 'remove'))
})

test('a created file the device added to, and a file that was already there, are written, not removed', () => {
  const { home, backups } = makeDevice()
  put(home, { '.pi/agent/settings.json': '{"defaultProvider":"x"}' })
  const first = planFor(home, backups, settingsOnly(SETTINGS))
  apply(first.changes, { home, run })
  put(home, { '.claude/settings.json': '{"model":"opus","theme":"dark"}' })
  const second = planFor(home, join(backups, 'later'), null, first.state)
  apply(second.changes, { home, run })
  assert.deepEqual(readKeys(read(home, '.pi/agent/settings.json'), 'json'), { defaultProvider: 'x' })
  assert.deepEqual(readKeys(read(home, '.claude/settings.json'), 'json'), { theme: 'dark' })
  assert.ok(!existsSync(join(home, '.codex/config.toml')))
})

const VERCEL = 'vercel@claude-plugins-official'
const PYRIGHT = 'pyright-lsp@claude-plugins-official'
const withPlugins = (enabledPlugins) => settingsOnly({ 'claude-code': { enabledPlugins } })
const runsOf = (part) => part.changes.filter((change) => change.do === 'run')
const installedOf = (home) => Object.keys(JSON.parse(read(home, '.claude/plugins/installed_plugins.json')).plugins)

test('an enabled plugin that is not installed is installed by claude\'s own command, whose undo uninstalls it', () => {
  const { home, backups } = makeDevice()
  const { env, claude, run: runClaude } = claudeFor(home)
  const part = planFor(home, backups, withPlugins({ [VERCEL]: true, [PYRIGHT]: false }), NONE, env)
  assert.deepEqual(runsOf(part).map(({ do: action, argv, undo, asks, path }) => ({ action, argv, undo, asks, path })), [{
    action: 'run', argv: [claude, 'plugin', 'install', VERCEL], undo: [claude, 'plugin', 'uninstall', VERCEL],
    asks: false, path: join(home, '.claude/settings.json'),
  }])
  assert.match(runsOf(part)[0].why, /vercel@claude-plugins-official.*Claude Code/)
  const { failed } = apply(part.changes, { home, run: runClaude })
  assert.deepEqual(failed, [])
  assert.deepEqual(installedOf(home), [VERCEL])
  const live = readKeys(read(home, '.claude/settings.json'), 'json')
  assert.deepEqual(live.enabledPlugins, { [VERCEL]: true, [PYRIGHT]: false })
  assert.deepEqual(planFor(home, backups, withPlugins({ [VERCEL]: true, [PYRIGHT]: false }), part.state, env).changes, [])
})

test('an installed plugin is not installed again; the record is read from CLAUDE_CONFIG_DIR when it is set', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/plugins/installed_plugins.json': JSON.stringify({ plugins: { [VERCEL]: [{ scope: 'user' }] } }) })
  const { env } = claudeFor(home)
  const wanted = withPlugins({ [VERCEL]: true, [PYRIGHT]: true })
  assert.deepEqual(runsOf(planFor(home, backups, wanted, NONE, env)).map((change) => change.argv.at(-1)), [PYRIGHT])
  const folder = tempFolder('claude folder')
  put(folder, { 'plugins/installed_plugins.json': JSON.stringify({ plugins: { [PYRIGHT]: [{ scope: 'user' }] } }) })
  const elsewhere = { ...env, CLAUDE_CONFIG_DIR: folder }
  assert.deepEqual(runsOf(planFor(home, backups, wanted, NONE, elsewhere)).map((change) => change.argv.at(-1)), [VERCEL])
})

test('a missing or unreadable install record means nothing is installed', () => {
  const { home, backups } = makeDevice()
  const { env } = claudeFor(home)
  put(home, { '.claude/plugins/installed_plugins.json': '{ not json' })
  assert.equal(runsOf(planFor(home, backups, withPlugins({ [VERCEL]: true }), NONE, env)).length, 1)
  put(home, { '.claude/plugins/installed_plugins.json': '[]' })
  assert.equal(runsOf(planFor(home, backups, withPlugins({ [VERCEL]: true }), NONE, env)).length, 1)
})

test('a plugin installed only for a project is not installed for the user', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/plugins/installed_plugins.json': JSON.stringify({ plugins: { [VERCEL]: [{ scope: 'project' }, { scope: 'local' }] } }) })
  const { env } = claudeFor(home)
  assert.equal(runsOf(planFor(home, backups, withPlugins({ [VERCEL]: true }), NONE, env)).length, 1)
})

test('without claude on PATH the key is written, nothing runs, and each pending install is named', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/plugins/installed_plugins.json': JSON.stringify({ plugins: { [PYRIGHT]: [{ scope: 'user' }] } }) })
  const part = planFor(home, backups, withPlugins({ [VERCEL]: true, [PYRIGHT]: true, other: false }), NONE, { PATH: '/nonexistent' })
  assert.deepEqual(runsOf(part), [])
  assert.deepEqual(part.warnings, [`Claude Code not found: plugin ${VERCEL} is installed on a later run`])
  apply(part.changes, { home, run })
  assert.deepEqual(readKeys(read(home, '.claude/settings.json'), 'json').enabledPlugins, { [VERCEL]: true, [PYRIGHT]: true, other: false })
})

test('a failed plugin install is reported, the settings are still ours, and the next run installs again', () => {
  const { home, backups } = makeDevice()
  const { env, run: runClaude } = claudeFor(home, {}, { fails: true })
  const part = planFor(home, backups, withPlugins({ [VERCEL]: true }), NONE, env)
  const { failed } = apply(part.changes, { home, run: runClaude })
  assert.equal(failed.length, 1)
  assert.equal(failed[0].change.argv.at(-1), VERCEL)
  const kept = keepEarlierClaims(part.state, NONE, failed)
  assert.deepEqual(kept, { settings: part.state.settings, mcp: {} })
  assert.deepEqual(part.state.settings['claude-code'].keys, { enabledPlugins: { [VERCEL]: true } })
  assert.equal(runsOf(planFor(home, backups, withPlugins({ [VERCEL]: true }), kept, env)).length, 1)
})

test('the install runs after the settings write, which saw the file before the command rewrote it', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/settings.json': '{"model":"x"}\n' })
  const { env, run: runClaude } = claudeFor(home)
  const part = planFor(home, backups, withPlugins({ [VERCEL]: true }), NONE, env)
  assert.deepEqual(part.changes.map((change) => change.do), ['write', 'run'])
  const { failed } = apply(part.changes, { home, run: runClaude })
  assert.deepEqual(failed, [])
  const live = readKeys(read(home, '.claude/settings.json'), 'json')
  assert.deepEqual(Object.keys(live.extraKnownMarketplaces), ['claude-plugins-official'])
  assert.equal(live.enabledPlugins[VERCEL], true)
  assert.deepEqual(planFor(home, join(backups, 'later'), withPlugins({ [VERCEL]: true }), part.state, env).changes, [])
})

test('after the command rewrote settings.json, removing the plugin gives our keys back and keeps its marketplace', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/settings.json': '{"model":"x"}\n' })
  const { env, run: runClaude } = claudeFor(home)
  const first = planFor(home, backups, withPlugins({ [VERCEL]: true }), NONE, env)
  apply(first.changes, { home, run: runClaude })
  const second = planFor(home, join(backups, 'later'), settingsOnly({}), first.state, env)
  assert.deepEqual(second.left, [])
  apply(second.changes, { home, run: runClaude })
  const live = readKeys(read(home, '.claude/settings.json'), 'json')
  assert.deepEqual(Object.keys(live).sort(), ['extraKnownMarketplaces', 'model'])
})

const claimedPlugins = (...installed) => ({ ...NONE, claudePlugins: { installed } })

test('a plugin this run installs is claimed; one already installed is the device\'s and is not', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/plugins/installed_plugins.json': JSON.stringify({ plugins: { [PYRIGHT]: [{ scope: 'user' }] } }) })
  const { env, run: runClaude } = claudeFor(home)
  const wanted = withPlugins({ [VERCEL]: true, [PYRIGHT]: true })
  const first = planFor(home, backups, wanted, NONE, env)
  apply(first.changes, { home, run: runClaude })
  assert.deepEqual(first.state.claudePlugins, { installed: [VERCEL] })
  assert.deepEqual(planFor(home, join(backups, 'later'), wanted, first.state, env).state.claudePlugins, { installed: [VERCEL] })
})

test('remove uninstalls what we installed, after the writes, and leaves the device\'s plugin; the state then holds no claim', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/plugins/installed_plugins.json': JSON.stringify({ plugins: { [PYRIGHT]: [{ scope: 'user' }] } }) })
  const { env, claude, run: runClaude } = claudeFor(home)
  const first = planFor(home, backups, withPlugins({ [VERCEL]: true, [PYRIGHT]: true }), NONE, env)
  apply(first.changes, { home, run: runClaude })
  const second = planFor(home, join(backups, 'later'), null, first.state, env)
  assert.deepEqual(second.changes.map((change) => change.do), ['write', 'run'])
  assert.deepEqual(runsOf(second)[0].argv, [claude, 'plugin', 'uninstall', VERCEL])
  assert.deepEqual(runsOf(second)[0].undo, [claude, 'plugin', 'install', VERCEL])
  const { failed } = apply(second.changes, { home, run: runClaude })
  assert.deepEqual(failed, [])
  assert.deepEqual(installedOf(home), [PYRIGHT])
  assert.equal(second.state.claudePlugins, undefined)
  assert.ok(!('claudePlugins' in second.state))
})

test('a plugin that leaves the default is uninstalled; a claimed one already gone is dropped with no command', () => {
  const { home, backups } = makeDevice()
  const { env, run: runClaude } = claudeFor(home)
  const first = planFor(home, backups, withPlugins({ [VERCEL]: true, [PYRIGHT]: true }), NONE, env)
  apply(first.changes, { home, run: runClaude })
  assert.deepEqual(first.state.claudePlugins, { installed: [VERCEL, PYRIGHT] })
  const second = planFor(home, join(backups, 'later'), withPlugins({ [VERCEL]: true }), first.state, env)
  assert.deepEqual(runsOf(second).map((change) => change.argv.slice(1)), [['plugin', 'uninstall', PYRIGHT]])
  assert.deepEqual(second.state.claudePlugins, { installed: [VERCEL] })
  apply(second.changes, { home, run: runClaude })
  put(home, { '.claude/plugins/installed_plugins.json': JSON.stringify({ plugins: {} }) })
  const third = planFor(home, join(backups, 'later 2'), null, second.state, env)
  assert.deepEqual(runsOf(third), [])
  assert.ok(!('claudePlugins' in third.state))
})

test('without claude on PATH a claimed plugin that leaves is kept in the claim and named', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/plugins/installed_plugins.json': JSON.stringify({ plugins: { [VERCEL]: [{ scope: 'user' }] } }) })
  const part = planFor(home, backups, settingsOnly({}), claimedPlugins(VERCEL), { PATH: '/nonexistent' })
  assert.deepEqual(runsOf(part), [])
  assert.deepEqual(part.state.claudePlugins, { installed: [VERCEL] })
  assert.deepEqual(part.warnings, [`Claude Code not found: plugin ${VERCEL} is uninstalled on a later run`])
})

test('a failed install leaves no claim, and a failed uninstall keeps the claim', () => {
  const failedOn = (verb, name) => ({ change: { do: 'run', plugin: { verb, name } } })
  const next = { settings: {}, mcp: {}, claudePlugins: { installed: [VERCEL] } }
  assert.deepEqual(keepEarlierClaims(next, NONE, [failedOn('install', VERCEL)]), { settings: {}, mcp: {} })
  assert.deepEqual(keepEarlierClaims(next, claimedPlugins(VERCEL), [failedOn('install', VERCEL)]), next)
  assert.deepEqual(keepEarlierClaims({ settings: {}, mcp: {} }, claimedPlugins(VERCEL), [failedOn('uninstall', VERCEL)]), claimedPlugins(VERCEL))
  assert.deepEqual(next.claudePlugins, { installed: [VERCEL] })
})

test('a failing uninstall in remove keeps the claim, so the next run tries again', () => {
  const { home, backups } = makeDevice()
  const ok = claudeFor(home)
  const first = planFor(home, backups, withPlugins({ [VERCEL]: true }), NONE, ok.env)
  apply(first.changes, { home, run: ok.run })
  const bad = claudeFor(home, {}, { fails: true })
  const second = planFor(home, join(backups, 'later'), null, first.state, bad.env)
  const { failed } = apply(second.changes, { home, run: bad.run })
  assert.equal(failed.length, 1)
  assert.deepEqual(keepEarlierClaims(second.state, first.state, failed).claudePlugins, { installed: [VERCEL] })
})

test('plan() carries the plugin claim through, and a left settings file keeps it', () => {
  const { home, backups } = makeDevice()
  const { root, wanted } = makeDefault()
  wanted.settings = { 'claude-code': { enabledPlugins: { [VERCEL]: true } } }
  const { env } = claudeFor(home)
  const state = { version: 1, files: {}, links: {}, settings: {}, mcp: {}, claudePlugins: { installed: [VERCEL] } }
  put(home, { '.claude/settings.json': '{ // broken\n}' })
  assert.deepEqual(plan({ wanted, root, home, state, backups, env }).next.claudePlugins, { installed: [VERCEL] })
  put(home, { '.claude/settings.json': '{}' })
  assert.deepEqual(plan({ wanted, root, home, state, backups, env }).next.claudePlugins, { installed: [VERCEL] })
})

test('remove without claude names the command to run by hand for each plugin we installed', () => {
  const { home, backups } = makeDevice()
  const { env } = claudeFor(home)
  const first = planFor(home, backups, withPlugins({ [VERCEL]: true }), NONE, env)
  apply(first.changes, { home, run: claudeFor(home).run })
  const part = planFor(home, join(backups, 'later'), null, first.state, { PATH: '/nonexistent' })
  assert.deepEqual(runsOf(part), [])
  assert.deepEqual(part.warnings, [`Claude Code is not installed, so plugin ${VERCEL} is not uninstalled: run \`claude plugin uninstall ${VERCEL}\` once it is.`])
})

test('a device\'s own false entry for a plugin we installed is gone after remove; its other entries stay', () => {
  const { home, backups } = makeDevice()
  put(home, { '.claude/settings.json': JSON.stringify({ enabledPlugins: { [VERCEL]: false, 'mine@x': true } }) })
  const { env, run: runClaude } = claudeFor(home)
  const first = planFor(home, backups, withPlugins({ [VERCEL]: true }), NONE, env)
  apply(first.changes, { home, run: runClaude })
  const second = planFor(home, join(backups, 'later'), null, first.state, env)
  apply(second.changes, { home, run: runClaude })
  assert.deepEqual(liveClaude(home).enabledPlugins, { 'mine@x': true })
  assert.deepEqual(installedOf(home), [])
})
