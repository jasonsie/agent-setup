import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from '../src/apply.js'
import { plan } from '../src/plan.js'
import { makeDefault, makeDevice, put } from './helpers.js'

const EMPTY = { version: 1, files: {}, links: {}, settings: {}, mcp: {} }
const paths = (result, kind) => result.changes.filter((c) => c.do === kind).map((c) => c.path)

test('an empty home gets 4 rules files, the dotfiles and links in 3 skills folders; nothing asks', () => {
  const { root, wanted } = makeDefault({ 'house-style': {}, tutor: {} })
  const { home, backups } = makeDevice()
  const result = plan({ wanted, root, home, state: EMPTY, backups })
  assert.equal(paths(result, 'write').length, 5)
  assert.deepEqual(paths(result, 'link').filter((p) => p.endsWith('/house-style')).map((p) => p.slice(home.length + 1)).sort(),
    ['.agents/skills/house-style', '.claude/skills/house-style', '.gemini/config/skills/house-style'])
  assert.ok(result.changes.every((c) => c.asks === false))
  assert.deepEqual(result.left, [])
  assert.equal(result.changes.find((c) => c.path.endsWith('CLAUDE.md')).data.toString(), 'my rules\n')
})

test('links go through the installed copy, to the plugin root or to each skill of an outside plugin', () => {
  const { root, wanted } = makeDefault({ own: {}, outside: { skills: ['matt-tdd'] } })
  const { home, backups } = makeDevice()
  const links = Object.fromEntries(plan({ wanted, root, home, state: EMPTY, backups }).changes
    .filter((c) => c.do === 'link' && c.path.includes('.claude')).map((c) => [c.path.split('/').pop(), c.target]))
  assert.equal(links.own, join(home, '.local/share/agent-setup/current/plugins/own'))
  assert.equal(links['matt-tdd'], join(home, '.local/share/agent-setup/current/plugins/outside/matt-tdd'))
})

test('a plugin limited to Codex, Pi and Antigravity has no link in ~/.claude/skills', () => {
  const { root, wanted } = makeDefault({ 'obra-superpowers': { skills: ['obra-a'], agents: ['codex', 'pi', 'antigravity'] } })
  const { home, backups } = makeDevice()
  const links = paths(plan({ wanted, root, home, state: EMPTY, backups }), 'link').map((p) => p.slice(home.length + 1)).sort()
  assert.deepEqual(links, ['.agents/skills/obra-a', '.gemini/config/skills/obra-a'])
})

test('a plugin folder missing from the copy goes to left, and the rest is planned', () => {
  const { root, wanted } = makeDefault({ tutor: {} })
  wanted.plugins.ghost = {}
  const { home, backups } = makeDevice()
  const result = plan({ wanted, root, home, state: EMPTY, backups })
  assert.equal(result.left.length, 1)
  assert.match(result.left[0].why, /ghost/)
  assert.equal(paths(result, 'link').length, 3)
})

test('~/.claude/skills as a link goes to left and the other agents are planned', () => {
  const { root, wanted } = makeDefault({ tutor: {} })
  const { home, backups } = makeDevice()
  const dotfilesRepo = join(home, '..', 'dotfiles repo')
  mkdirSync(dotfilesRepo)
  mkdirSync(join(home, '.claude'))
  symlinkSync(dotfilesRepo, join(home, '.claude/skills'))
  const result = plan({ wanted, root, home, state: EMPTY, backups })
  assert.deepEqual(result.left.map((l) => l.path), [join(home, '.claude/skills/tutor')])
  assert.match(result.left[0].why, /is a link/)
  assert.equal(paths(result, 'link').length, 2)
})

test('a rules file we did not write asks and is backed up; the same bytes plan nothing', () => {
  const { root, wanted } = makeDefault()
  const { home, backups } = makeDevice()
  put(home, { '.claude/CLAUDE.md': 'mine', '.codex/AGENTS.md': 'my rules\n' })
  const result = plan({ wanted, root, home, state: EMPTY, backups })
  const claude = result.changes.find((c) => c.path === join(home, '.claude/CLAUDE.md'))
  assert.equal(claude.asks, true)
  assert.equal(claude.backup, join(backups, '.claude/CLAUDE.md'))
  assert.equal(result.next.files['.claude/CLAUDE.md'].backup, join(backups, '.claude/CLAUDE.md'))
  assert.ok(!result.changes.some((c) => c.path.endsWith('.codex/AGENTS.md')))
  assert.ok(!('.codex/AGENTS.md' in result.next.files))
})

test('an override file that hides the rules is warned about', () => {
  const { root, wanted } = makeDefault()
  const { home, backups } = makeDevice()
  put(home, { '.pi/agent/AGENTS.override.md': '' })
  const { warnings } = plan({ wanted, root, home, state: EMPTY, backups })
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /AGENTS\.override\.md/)
})

test('plan does not change the state it was given', () => {
  const { root, wanted } = makeDefault({ tutor: {} })
  const { home, backups } = makeDevice()
  const state = structuredClone(EMPTY)
  plan({ wanted, root, home, state, backups })
  assert.deepEqual(state, EMPTY)
})

const converged = (config, device, state = EMPTY, backups = device.backups) => {
  const result = plan({ ...config, home: device.home, state, backups })
  apply(result.changes, { home: device.home, run: () => {} })
  return result.next
}

test('plan needs the backups folder', () => {
  const { root, wanted } = makeDefault()
  const { home } = makeDevice()
  assert.throws(() => plan({ wanted, root, home, state: EMPTY }), /backups/)
})

test('a folder that became a link keeps its owned entries and backups in next', () => {
  const config = makeDefault({ tutor: {} })
  const device = makeDevice()
  put(device.home, { '.claude/CLAUDE.md': 'ORIGINAL' })
  const state = converged(config, device)
  const moved = join(device.home, '..', 'dotfiles claude')
  mkdirSync(moved)
  rmSync(join(device.home, '.claude'), { recursive: true })
  symlinkSync(moved, join(device.home, '.claude'))
  const result = plan({ ...config, home: device.home, state, backups: join(device.backups, '..', 't2') })
  assert.ok(result.left.length >= 2)
  assert.deepEqual(result.next.files['.claude/CLAUDE.md'], state.files['.claude/CLAUDE.md'])
  assert.deepEqual(result.next.links['.claude/skills/tutor'], state.links['.claude/skills/tutor'])
})

test('our file replaced by a link goes to left and keeps its entry', () => {
  const config = makeDefault()
  const device = makeDevice()
  put(device.home, { '.claude/CLAUDE.md': 'ORIGINAL', 'repo/CLAUDE.md': 'repo' })
  const state = converged(config, device)
  unlinkSync(join(device.home, '.claude/CLAUDE.md'))
  symlinkSync(join(device.home, 'repo/CLAUDE.md'), join(device.home, '.claude/CLAUDE.md'))
  const result = plan({ ...config, home: device.home, state, backups: join(device.backups, '..', 't2') })
  assert.equal(result.left.length, 1)
  assert.deepEqual(result.next.files['.claude/CLAUDE.md'], state.files['.claude/CLAUDE.md'])
})

// R40: a path that left the default and is no longer ours is named once, with its backup, then forgotten.
test('on remove, a skill link the owner replaced with a folder is named once with its backup, then forgotten', () => {
  const config = makeDefault({ tutor: {} })
  const device = makeDevice()
  put(device.home, { '.claude/skills/tutor/SKILL.md': 'the owner\'s first' })
  const state = converged(config, device)
  const link = join(device.home, '.claude/skills/tutor')
  unlinkSync(link)
  put(device.home, { '.claude/skills/tutor/SKILL.md': 'the owner\'s second' })
  const removal = plan({ ...config, wanted: null, home: device.home, state, backups: join(device.backups, '..', 't2') })
  assert.deepEqual(removal.left, [{ path: link, why: `no longer the link agent-setup made, so it stays; what was there before agent-setup is in ${state.links['.claude/skills/tutor'].backup}` }])
  assert.equal(removal.next.links['.claude/skills/tutor'], undefined)
  const again = plan({ ...config, wanted: null, home: device.home, state: removal.next, backups: join(device.backups, '..', 't3') })
  assert.deepEqual(again.left, [])
})

test('on remove, a path under a folder that became a link is named once, to delete by hand, then forgotten', () => {
  const config = makeDefault({ tutor: {} })
  const device = makeDevice()
  const state = converged(config, device)
  const moved = join(device.home, '..', 'dotfiles claude')
  mkdirSync(moved)
  rmSync(join(device.home, '.claude'), { recursive: true })
  symlinkSync(moved, join(device.home, '.claude'))
  const removal = plan({ ...config, wanted: null, home: device.home, state, backups: join(device.backups, '..', 't2') })
  const underLink = removal.left.filter((one) => one.path.startsWith(join(device.home, '.claude/')))
  assert.deepEqual(underLink.map((one) => one.path.slice(device.home.length + 1)).sort(), ['.claude/CLAUDE.md', '.claude/skills/tutor'])
  assert.ok(underLink.every((one) => one.why === `${join(device.home, '.claude')} is a link, so agent-setup does not touch it: delete it by hand if you no longer want it`))
  assert.equal(removal.next.files['.claude/CLAUDE.md'], undefined)
  assert.equal(removal.next.links['.claude/skills/tutor'], undefined)
})

test('our file deleted on the device: remove plans a restore of the original', () => {
  const config = makeDefault()
  const device = makeDevice()
  put(device.home, { '.claude/CLAUDE.md': 'ORIGINAL' })
  const state = converged(config, device)
  unlinkSync(join(device.home, '.claude/CLAUDE.md'))
  const result = plan({ ...config, wanted: null, home: device.home, state, backups: join(device.backups, '..', 't2') })
  const change = result.changes.find((c) => c.path.endsWith('.claude/CLAUDE.md'))
  assert.equal(change.restore, state.files['.claude/CLAUDE.md'].backup)
  assert.equal(change.seen, 'absent')
})

test('a plugin missing from the copy keeps its links: none is planned for removal', () => {
  const config = makeDefault({ tutor: {} })
  const device = makeDevice()
  const state = converged(config, device)
  rmSync(join(config.root, 'plugins/tutor'), { recursive: true })
  const result = plan({ ...config, home: device.home, state, backups: join(device.backups, '..', 't2') })
  assert.equal(result.left.length, 1)
  assert.deepEqual(paths(result, 'remove'), [])
  assert.deepEqual(result.next.links, state.links)
})

test('an unreadable folder goes to left instead of throwing', () => {
  const config = makeDefault()
  const device = makeDevice()
  mkdirSync(join(device.home, '.codex'))
  chmodSync(join(device.home, '.codex'), 0o000)
  try {
    const result = plan({ ...config, home: device.home, state: EMPTY, backups: device.backups })
    assert.ok(result.left.some((l) => l.path === join(device.home, '.codex/AGENTS.md')))
  } finally {
    chmodSync(join(device.home, '.codex'), 0o755)
  }
})

test('an unreadable ~/.pi (two levels above a rules file) goes to left; other agents are planned', () => {
  const config = makeDefault()
  const device = makeDevice()
  mkdirSync(join(device.home, '.pi'))
  chmodSync(join(device.home, '.pi'), 0o000)
  try {
    const result = plan({ ...config, home: device.home, state: EMPTY, backups: device.backups })
    assert.ok(result.left.some((l) => l.path === join(device.home, '.pi/agent/AGENTS.md')))
    assert.ok(result.changes.some((c) => c.path === join(device.home, '.claude/CLAUDE.md')))
  } finally {
    chmodSync(join(device.home, '.pi'), 0o755)
  }
})
