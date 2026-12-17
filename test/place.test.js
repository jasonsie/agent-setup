import assert from 'node:assert/strict'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from '../src/apply.js'
import { plan } from '../src/plan.js'
import { makeDefault, makeDevice, put, snapshot } from './helpers.js'

const EMPTY = { version: 1, files: {}, links: {}, settings: {}, mcp: {} }

// One run as the CLI does it: plan, apply, keep `next` as the state.
function converge(device, { wanted, root }, state, backups = device.backups) {
  const result = plan({ wanted, root, home: device.home, state, backups })
  apply(result.changes, { home: device.home, run: () => {} })
  return result
}

const read = (...parts) => readFileSync(join(...parts), 'utf8')

test('an empty home gets the rules, the dotfiles and the links', () => {
  const device = makeDevice()
  const config = makeDefault({ 'house-style': {}, pack: { skills: ['matt-a', 'matt-b'] } })
  const { next } = converge(device, config, EMPTY)
  for (const rules of ['.claude/CLAUDE.md', '.codex/AGENTS.md', '.pi/agent/AGENTS.md', '.gemini/GEMINI.md']) {
    assert.equal(read(device.home, rules), 'my rules\n')
  }
  assert.equal(read(device.home, '.config/ghostty/config'), 'font-size = 14\n')
  const installed = join(device.home, '.local/share/agent-setup/current/plugins')
  assert.equal(readlinkSync(join(device.home, '.claude/skills/house-style')), join(installed, 'house-style'))
  assert.equal(readlinkSync(join(device.home, '.agents/skills/matt-b')), join(installed, 'pack/matt-b'))
  assert.equal(Object.keys(next.links).length, 9)
})

test('plan again after apply has no changes', () => {
  const device = makeDevice()
  const config = makeDefault({ 'house-style': {}, pack: { skills: ['matt-a'] } })
  const { next } = converge(device, config, EMPTY)
  const again = plan({ ...config, home: device.home, state: next, backups: device.backups })
  assert.deepEqual(again.changes, [])
  assert.deepEqual(again.next, next)
})

test('a rules file we did not write asks; the backup holds the old bytes', () => {
  const device = makeDevice()
  put(device.home, { '.claude/CLAUDE.md': 'old rules' })
  const config = makeDefault()
  const result = plan({ ...config, home: device.home, state: EMPTY, backups: device.backups })
  assert.equal(result.changes.find((c) => c.path.endsWith('.claude/CLAUDE.md')).asks, true)
  converge(device, config, EMPTY)
  assert.equal(read(device.backups, '.claude/CLAUDE.md'), 'old rules')
  assert.equal(read(device.home, '.claude/CLAUDE.md'), 'my rules\n')
})

test('the same bytes already there are left out of state, so remove leaves them', () => {
  const device = makeDevice()
  put(device.home, { '.codex/AGENTS.md': 'my rules\n' })
  const config = makeDefault()
  const { next } = converge(device, config, EMPTY)
  assert.ok(!('.codex/AGENTS.md' in next.files))
  converge(device, { ...config, wanted: null }, next)
  assert.equal(read(device.home, '.codex/AGENTS.md'), 'my rules\n')
  assert.ok(!existsSync(join(device.home, '.claude/CLAUDE.md')))
})

test('our file edited on the device asks; the backup holds the edit', () => {
  const device = makeDevice()
  const config = makeDefault()
  const { next } = converge(device, config, EMPTY)
  writeFileSync(join(device.home, '.claude/CLAUDE.md'), 'my edit')
  const later = join(device.backups, '..', 't2')
  const second = converge(device, config, next, later)
  assert.equal(second.changes.find((c) => c.path.endsWith('.claude/CLAUDE.md')).asks, true)
  assert.equal(read(later, '.claude/CLAUDE.md'), 'my edit')
  assert.equal(read(device.home, '.claude/CLAUDE.md'), 'my rules\n')
})

test('a skill or dotfile that leaves the default is removed; an earlier file comes back', () => {
  const device = makeDevice()
  put(device.home, { '.config/ghostty/config': 'my ghostty' })
  const config = makeDefault({ tutor: {}, 'affaan-m-onboard': {} })
  const { next } = converge(device, config, EMPTY)
  assert.equal(read(device.backups, '.config/ghostty/config'), 'my ghostty')
  delete config.wanted.plugins.tutor
  config.wanted.dotfiles = {}
  const result = converge(device, config, next)
  assert.ok(result.changes.every((c) => c.do === 'remove' && c.asks))
  assert.ok(!existsSync(join(device.home, '.claude/skills/tutor')))
  assert.ok(lstatSync(join(device.home, '.claude/skills/affaan-m-onboard')).isSymbolicLink())
  assert.equal(read(device.home, '.config/ghostty/config'), 'my ghostty')
  assert.ok(!('.claude/skills/tutor' in result.next.links))
})

test('a renamed plugin: its skill links follow without asking; a renamed skill goes and the new one comes', () => {
  const device = makeDevice()
  const { next } = converge(device, makeDefault({ onboard: {}, 'agent-skills': { skills: ['addy-tdd-workflow'] } }), EMPTY)
  const renamed = makeDefault({ 'affaan-m-onboard': {}, 'addyosmani-agent-skills': { skills: ['addy-tdd-workflow'] } })
  const result = converge(device, renamed, next, join(device.backups, '..', 't2'))
  const tdd = result.changes.filter((c) => c.path.endsWith('/addy-tdd-workflow'))
  assert.equal(tdd.length, 3)
  assert.ok(tdd.every((c) => c.do === 'link' && !c.asks && !c.backup))
  assert.match(readlinkSync(join(device.home, '.claude/skills/addy-tdd-workflow')), /\/plugins\/addyosmani-agent-skills\/addy-tdd-workflow$/)
  const removed = result.changes.filter((c) => c.do === 'remove')
  assert.deepEqual(removed.map((c) => c.path.slice(device.home.length + 1)).sort(),
    ['.agents/skills/onboard', '.claude/skills/onboard', '.gemini/config/skills/onboard'])
  assert.ok(removed.every((c) => c.asks))
  assert.ok(lstatSync(join(device.home, '.claude/skills/affaan-m-onboard')).isSymbolicLink())
  assert.deepEqual(plan({ ...renamed, home: device.home, state: result.next, backups: join(device.backups, '..', 't3') }).changes, [])
})

test('a folder where a skill link goes asks, moves to the backup, and wanted null brings it back', () => {
  const device = makeDevice()
  put(device.home, { '.claude/skills/tutor/notes.md': 'my skill', '.claude/skills/tutor/sub/x.md': 'deep' })
  const config = makeDefault({ tutor: {} })
  const result = plan({ ...config, home: device.home, state: EMPTY, backups: device.backups })
  assert.equal(result.changes.find((c) => c.path.endsWith('.claude/skills/tutor')).asks, true)
  const { next } = converge(device, config, EMPTY)
  assert.ok(lstatSync(join(device.home, '.claude/skills/tutor')).isSymbolicLink())
  assert.equal(read(device.backups, '.claude/skills/tutor/sub/x.md'), 'deep')
  converge(device, { ...config, wanted: null }, next, join(device.backups, '..', 't2'))
  assert.equal(read(device.home, '.claude/skills/tutor/notes.md'), 'my skill')
  assert.equal(read(device.home, '.claude/skills/tutor/sub/x.md'), 'deep')
})

test('~/.claude/skills as a link is left alone and the other agents are done', () => {
  const device = makeDevice()
  const kept = join(device.home, '..', 'dotfiles repo')
  put(kept, { 'skills/mine/SKILL.md': 'x' })
  mkdirSync(join(device.home, '.claude'))
  symlinkSync(join(kept, 'skills'), join(device.home, '.claude/skills'))
  const before = snapshot(kept)
  const { left } = converge(device, makeDefault({ tutor: {} }), EMPTY)
  assert.deepEqual(snapshot(kept), before)
  assert.deepEqual(left.map((l) => l.path), [join(device.home, '.claude/skills/tutor')])
  assert.ok(lstatSync(join(device.home, '.agents/skills/tutor')).isSymbolicLink())
  assert.ok(lstatSync(join(device.home, '.gemini/config/skills/tutor')).isSymbolicLink())
})

test('a file that changes between plan and apply throws and leaves everything as before', () => {
  const device = makeDevice()
  const config = makeDefault({ tutor: {} })
  put(device.home, { '.pi/agent/AGENTS.md': 'old' })
  const before = snapshot(device.home)
  const { changes } = plan({ ...config, home: device.home, state: EMPTY, backups: device.backups })
  writeFileSync(join(device.home, '.pi/agent/AGENTS.md'), 'saved by the agent meanwhile')
  const expected = { ...before, '/.pi/agent/AGENTS.md': 'saved by the agent meanwhile' }
  assert.throws(() => apply(changes, { home: device.home, run: () => {} }), /changed since the plan/)
  assert.deepEqual(snapshot(device.home), expected)
  assert.ok(!existsSync(join(device.backups, '.pi')))
})

test('the third write fails: the first two are undone and state is as given', () => {
  const device = makeDevice()
  const config = makeDefault()
  mkdirSync(join(device.home, '.pi'), { mode: 0o755 })
  const before = snapshot(device.home)
  const state = structuredClone(EMPTY)
  const { changes } = plan({ ...config, home: device.home, state, backups: device.backups })
  chmodSync(join(device.home, '.pi'), 0o500)
  try {
    assert.throws(() => apply(changes, { home: device.home, run: () => {} }), /EACCES/)
  } finally {
    chmodSync(join(device.home, '.pi'), 0o755)
  }
  assert.deepEqual(snapshot(device.home), before)
  assert.deepEqual(state, EMPTY)
})

// M1: the device's own target is kept, as any replaced thing that was not ours is.
test('a link the device pointed elsewhere is moved to the backups before ours replaces it, and back on undo', () => {
  const device = makeDevice()
  const config = makeDefault({ tutor: {} })
  const { next } = converge(device, config, EMPTY)
  const link = join(device.home, '.claude/skills/tutor')
  unlinkSync(link)
  symlinkSync('/somewhere/else', link)
  const backups = join(device.backups, '..', 't2')
  const result = plan({ ...config, home: device.home, state: next, backups })
  const change = result.changes.find((c) => c.path === link)
  assert.equal(change.backup, join(backups, '.claude/skills/tutor'))
  const clash = { do: 'link', path: join(device.home, 'x'), why: 'x', asks: false, seen: 'file', target: '/t' }
  assert.throws(() => apply([change, clash], { home: device.home, run: () => {} }), /changed since the plan/)
  assert.equal(readlinkSync(link), '/somewhere/else')
  assert.ok(!existsSync(change.backup))
  apply([change], { home: device.home, run: () => {} })
  assert.equal(readlinkSync(change.backup), '/somewhere/else')
  assert.equal(readlinkSync(link), next.links['.claude/skills/tutor'].target)
  assert.deepEqual(result.next.links['.claude/skills/tutor'], next.links['.claude/skills/tutor'])
})

test('run changes call run(argv), and run(undo) when a later change fails', () => {
  const device = makeDevice()
  const calls = []
  const changes = [
    { do: 'run', why: 'add server', asks: false, argv: ['tool', 'add'], undo: ['tool', 'remove'] },
    { do: 'link', path: join(device.home, 'x/link'), why: 'x', asks: false, seen: 'absent', target: '/t' },
    { do: 'link', path: join(device.home, 'x/link'), why: 'x again', asks: false, seen: 'absent', target: '/t' },
  ]
  assert.throws(() => apply(changes, { home: device.home, run: (argv) => calls.push(argv) }), /changed since the plan/)
  assert.deepEqual(calls, [['tool', 'add'], ['tool', 'remove']])
  assert.ok(!existsSync(join(device.home, 'x')))
})

// R39: an outside command that fails is named and skipped; the rest of the run goes on.
test('a run change whose command fails is skipped and returned; the rest is done and nothing is undone', () => {
  const device = makeDevice()
  const calls = []
  const write = { do: 'write', path: join(device.home, 'a.txt'), why: 'a', asks: false, seen: 'absent', data: Buffer.from('a'), mode: 0o644 }
  const refused = { do: 'run', why: 'add server', asks: false, argv: ['tool', 'add'], undo: ['tool', 'remove'] }
  const other = { do: 'run', why: 'add other', asks: false, argv: ['tool', 'other'], undo: ['tool', 'remove other'] }
  const run = (argv) => {
    calls.push(argv)
    if (argv[1] === 'add') throw new Error('refused')
  }
  const { failed } = apply([write, refused, other], { home: device.home, run })
  assert.deepEqual(failed.map(({ change, error }) => [change, error.message]), [[refused, 'refused']])
  assert.deepEqual(calls, [['tool', 'add'], ['tool', 'other']])
  assert.equal(read(device.home, 'a.txt'), 'a')
})

test('apply refuses a change that has no seen, and one under a folder that is a link', () => {
  const device = makeDevice()
  const elsewhere = join(device.home, '..', 'elsewhere')
  mkdirSync(elsewhere)
  symlinkSync(elsewhere, join(device.home, '.codex'))
  const bare = { do: 'write', path: join(device.home, '.codex/config.toml'), why: 'x', asks: false, data: Buffer.from('x'), mode: 0o644 }
  assert.throws(() => apply([bare], { home: device.home, run: () => {} }), /no seen/)
  assert.throws(() => apply([{ ...bare, seen: 'absent' }], { home: device.home, run: () => {} }), /changed since the plan/)
  assert.deepEqual(snapshot(elsewhere), {})
})

test('a backup never goes onto an existing path: apply throws and undoes everything', () => {
  const device = makeDevice()
  const config = makeDefault()
  put(device.home, { '.claude/CLAUDE.md': 'ORIGINAL' })
  const { next } = converge(device, config, EMPTY)
  writeFileSync(join(device.home, '.claude/CLAUDE.md'), 'EDIT')
  const before = snapshot(device.home)
  const result = plan({ ...config, home: device.home, state: next, backups: device.backups })
  assert.throws(() => apply(result.changes, { home: device.home, run: () => {} }), /already exists/)
  assert.deepEqual(snapshot(device.home), before)
  assert.equal(read(device.backups, '.claude/CLAUDE.md'), 'ORIGINAL')
})

test('remove gives back the original after the device edited then deleted our file', () => {
  const device = makeDevice()
  const config = makeDefault()
  put(device.home, { '.claude/CLAUDE.md': 'ORIGINAL' })
  const { next } = converge(device, config, EMPTY)
  unlinkSync(join(device.home, '.claude/CLAUDE.md'))
  converge(device, { ...config, wanted: null }, next, join(device.backups, '..', 't2'))
  assert.equal(read(device.home, '.claude/CLAUDE.md'), 'ORIGINAL')
})

test('a run change that carries a path and no seen is run without a fingerprint check', () => {
  const device = makeDevice()
  const calls = []
  const change = { do: 'run', path: join(device.home, '.claude.json'), why: 'add server', asks: false, argv: ['claude', 'mcp', 'add'] }
  apply([change], { home: device.home, run: (argv) => calls.push(argv) })
  assert.deepEqual(calls, [['claude', 'mcp', 'add']])
})
