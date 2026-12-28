import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { build, alteredPlugins, readBuild } from '../src/bundle.js'
import { fetchPlugin } from '../src/approve.js'
import { treeChecksum } from '../src/files.js'
import { skillCards, renderWhichSkill } from '../src/whichSkill.js'
import { tempFolder, put } from './helpers.js'

const repoRoot = join(import.meta.dirname, '..')
const FRAME = readFileSync(join(repoRoot, 'plugins/which-skill/SKILL.md'), 'utf8')
const skill = (name, head = '', body = 'body') => `---\nname: ${name}\n${head}---\n${body}\n`

function cardsOf(files, plugins) {
  const folder = tempFolder('plugins')
  put(folder, files)
  return skillCards(folder, plugins)
}

test('a description folds to one line whatever its form', () => {
  const cards = cardsOf({
    'a/SKILL.md': skill('a', 'description: one line  # note\n'),
    'b/SKILL.md': skill('b', 'description: wraps\n  over two\n  lines\n'),
    'c/SKILL.md': skill('c', 'description: |\n  literal\n  block\nother: 1\n'),
    'd/SKILL.md': skill('d', 'description: >\n  folded\n  block\n'),
    'e/SKILL.md': skill('e', 'description: "quoted \\"x\\" | pipe"\n'),
    'f/SKILL.md': skill('f', "description: 'it''s quoted'\n"),
    'g/SKILL.md': skill('g'),
    'h/SKILL.md': skill('h', 'description: "uses a #hash here"  # comment\n'),
  }, Object.fromEntries('abcdefgh'.split('').map(n => [n, {}])))
  const said = Object.fromEntries(cards.map(card => [card.skill, card.description]))
  assert.deepEqual(said, {
    a: 'one line', b: 'wraps over two lines', c: 'literal block', d: 'folded block',
    e: 'quoted "x" | pipe', f: "it's quoted", g: '', h: 'uses a #hash here',
  })
})

test('cards are sorted by skill and carry the plugin, the mark and the agents', () => {
  const cards = cardsOf({
    'zed/SKILL.md': skill('zed', 'description: last\n'),
    'alpha/SKILL.md': skill('alpha', 'description: first\ndisable-model-invocation: true\n'),
  }, { zed: { agents: ['codex', 'pi'] }, alpha: {} })
  assert.deepEqual(cards.map(c => [c.skill, c.plugin, c.youType, c.agents]), [
    ['alpha', 'alpha', true, null],
    ['zed', 'zed', false, ['codex', 'pi']],
  ])
})

test('an outside plugin that is not whole lists its flattened skills; a whole one its manifest and skills folder', () => {
  const cards = cardsOf({
    'flat/one/SKILL.md': skill('one', 'description: 1\n'),
    'flat/two/SKILL.md': skill('two', 'description: 2\n'),
    'flat/LICENSE': 'MIT',
    'whole/.claude-plugin/plugin.json': JSON.stringify({ name: 'whole', skills: ['./extra'] }),
    'whole/skills/in-skills/SKILL.md': skill('in-skills', 'description: 3\n'),
    'whole/extra/listed/SKILL.md': skill('listed', 'description: 4\n'),
  }, { flat: { source: 'github:o/r' }, whole: { source: 'github:o/w', install: 'plugin' } })
  assert.deepEqual(cards.map(c => [c.skill, c.plugin, c.whole ?? false]), [
    ['in-skills', 'whole', true], ['listed', 'whole', true], ['one', 'flat', false], ['two', 'flat', false],
  ])
})

test('the table has the mark, the pipe turned to a slash, the agents note and the whole-plugin note', () => {
  const text = renderWhichSkill(FRAME, [
    { skill: 'a', plugin: 'p', description: 'x | y', youType: true, agents: ['codex', 'pi'], whole: false },
    { skill: 'b', plugin: 'q', description: 'plain', youType: false, agents: null, whole: true },
  ])
  assert.ok(!text.includes('<generated table>'))
  assert.ok(text.startsWith('---\nname: which-skill\n'))
  const rows = text.split('\n').filter(line => line.startsWith('| `'))
  assert.equal(rows.length, 2)
  assert.match(rows[0], /^\| `a` \*\(you type\)\* \| p \| x \/ y /)
  assert.match(rows[0], /Codex and Pi only/)
  assert.doesNotMatch(rows[0], /q:b|:a`/)
  assert.doesNotMatch(rows[1], /\(you type\)|only/)
  assert.match(rows[1], /Claude Code and Codex list it as `q:b`/)
})

test('a frame without its marker is refused', () => {
  assert.throws(() => renderWhichSkill('no marker\n', []), /marker/)
})

function tarballOf(files, commit) {
  const work = mkdtempSync(join(tmpdir(), 'which-skill-tar-'))
  const top = join(work, `repo-${commit}`)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(top, path)), { recursive: true })
    writeFileSync(join(top, path), text)
  }
  execFileSync('tar', ['-czf', join(work, 'repo.tgz'), '-C', work, `repo-${commit}`])
  return readFileSync(join(work, 'repo.tgz'))
}

test('a built bundle has one row per skill, which-skill once, and no altered plugin', async () => {
  const commit = 'b'.repeat(40)
  const repos = {
    'github:o/r': { 'skills/o1/SKILL.md': skill('o1', 'description: outside one\n') },
    'github:o/w': {
      '.claude-plugin/plugin.json': JSON.stringify({ name: 'whole', version: '1.0.0' }),
      '.claude-plugin/marketplace.json': JSON.stringify({ name: 'whole-market', plugins: [{ name: 'whole', source: './' }] }),
      'skills/w1/SKILL.md': skill('w1', 'description: whole one\n'),
    },
  }
  const download = async ({ source }) => tarballOf(repos[source], commit)
  const checksumOf = async (source, whole) => {
    const probe = tempFolder('probe')
    await fetchPlugin({ source, commit, into: join(probe, 'x'), download, whole })
    return treeChecksum(join(probe, 'x'))
  }
  const root = tempFolder('root')
  put(root, {
    'config/config.json': JSON.stringify({ plugins: {
      mine: {},
      'only-codex': { agents: ['codex', 'pi'] },
      outside: { source: 'github:o/r', tag: 'v1', commit, checksum: await checksumOf('github:o/r', false) },
      whole: { source: 'github:o/w', tag: 'v1', install: 'plugin', commit, checksum: await checksumOf('github:o/w', true) },
      'which-skill': {},
    } }),
    'config/dotfiles.json': '{}',
    'config/rules.md': 'rules\n',
    'package.json': '{"name": "agent-setup", "version": "0.0.0"}\n',
    'plugins/mine/SKILL.md': skill('mine', 'description: mine\ndisable-model-invocation: true\n'),
    'plugins/only-codex/SKILL.md': skill('only-codex', 'description: codex side\n'),
    'plugins/which-skill/SKILL.md': FRAME,
  })
  const out = join(tempFolder('out'), 'agent-setup.tgz')
  await build({ root, version: '1.0.0', out, download })
  const unpacked = tempFolder('unpacked')
  execFileSync('tar', ['-xzf', out, '-C', unpacked])
  const bundle = join(unpacked, 'package')
  const text = readFileSync(join(bundle, 'plugins/which-skill/SKILL.md'), 'utf8')
  const rows = Object.fromEntries(text.split('\n').filter(line => line.startsWith('| `')).map(row => [row.match(/^\| `([^`]+)`/)[1], row]))
  assert.deepEqual(Object.keys(rows), ['mine', 'o1', 'only-codex', 'w1', 'which-skill'])
  assert.match(rows.mine, /\*\(you type\)\*/)
  assert.match(rows['only-codex'], /Codex and Pi only/)
  assert.match(rows.w1, /Claude Code and Codex list it as `whole:w1`/)
  for (const name of ['mine', 'o1', 'w1', 'which-skill']) assert.doesNotMatch(rows[name], /(?:Code|Codex|Pi|Antigravity) only\./, name)
  assert.ok(!text.includes('<generated table>'))
  assert.deepEqual(alteredPlugins(bundle, readBuild(bundle)), [])
  assert.ok(readFileSync(join(repoRoot, 'plugins/which-skill/SKILL.md'), 'utf8').includes('<generated table>'))
})

test('a built bundle\'s table lists the skills of the release that ships, not of config.json\'s', async () => {
  const [old, newer] = ['b'.repeat(40), 'c'.repeat(40)]
  const download = async ({ commit }) => tarballOf(
    { 'skills/o1/SKILL.md': skill('o1', `description: ${commit === old ? 'first release' : 'second release'}\n`) }, commit)
  const probe = join(tempFolder('probe'), 'x')
  await fetchPlugin({ source: 'github:o/r', commit: old, into: probe, download })
  const root = tempFolder('root')
  put(root, {
    'config/config.json': JSON.stringify({ plugins: {
      outside: { source: 'github:o/r', tag: 'outside--v1.0.0', commit: old, checksum: treeChecksum(probe), follow: 'latest' },
      'which-skill': {},
    } }),
    'config/dotfiles.json': '{}',
    'config/rules.md': 'rules\n',
    'package.json': '{"name": "agent-setup", "version": "0.0.0"}\n',
    'plugins/which-skill/SKILL.md': FRAME,
  })
  const out = join(tempFolder('out'), 'agent-setup.tgz')
  const listReleases = async () => [{ tag: 'outside--v1.1.0', commit: newer }]
  await build({ root, version: '1.0.0', out, download, listReleases, print: () => {} })
  const unpacked = tempFolder('unpacked')
  execFileSync('tar', ['-xzf', out, '-C', unpacked])
  const text = readFileSync(join(unpacked, 'package/plugins/which-skill/SKILL.md'), 'utf8')
  assert.match(text.split('\n').find(line => line.startsWith('| `o1`')), /second release/)
})
