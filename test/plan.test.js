import assert from 'node:assert/strict'
import { mkdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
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
  const { root, wanted } = makeDefault({ superpowers: { skills: ['obra-a'], agents: ['codex', 'pi', 'antigravity'] } })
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
  assert.equal(claude.backup, true)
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
