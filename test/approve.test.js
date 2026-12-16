import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, symlinkSync, chmodSync, lstatSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fetchPlugin, rewriteEntry, commitOfTag } from '../src/approve.js'

const COMMIT = 'a'.repeat(40)

function tempFolder(t) {
  const folder = mkdtempSync(join(tmpdir(), 'agent-setup-approve-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

// A tarball the way codeload makes one: everything under a `<repo>-<commit>/` folder. A value is text, or
// {text, mode}, or {link: target}.
function tarballOf(t, files, commit = COMMIT) {
  const work = tempFolder(t)
  const top = join(work, `repo-${commit}`)
  for (const [path, value] of Object.entries(files)) {
    mkdirSync(dirname(join(top, path)), { recursive: true })
    if (typeof value === 'string') writeFileSync(join(top, path), value)
    else if (value.link) symlinkSync(value.link, join(top, path))
    else writeFileSync(join(top, path), value.text)
    if (value.mode) chmodSync(join(top, path), value.mode)
  }
  execFileSync('tar', ['-czf', join(work, 'repo.tgz'), '-C', work, `repo-${commit}`])
  return readFileSync(join(work, 'repo.tgz'))
}

const downloading = bytes => async () => bytes

function treeOf(folder, prefix = '') {
  return readdirSync(join(folder, prefix), { withFileTypes: true }).flatMap(entry => {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name
    return entry.isDirectory() ? treeOf(folder, path) : [path]
  }).sort()
}

const SKILL = name => `---\nname: ${name}\n---\nbody\n`

async function fetched(t, files, extra = {}) {
  const into = join(tempFolder(t), 'out')
  await fetchPlugin({ source: 'github:o/r', commit: COMMIT, into, download: downloading(tarballOf(t, files)), ...extra })
  return into
}

test('fetchPlugin keeps skill folders and licence files, flattened', async t => {
  const into = await fetched(t, {
    'skills/alpha/SKILL.md': SKILL('alpha'),
    'skills/alpha/refs/a.md': 'a',
    'skills/beta/SKILL.md': SKILL('beta'),
    'LICENSE': 'MIT',
    'COPYING.txt': 'c',
    'NOTICE': 'n',
    'THIRD_PARTY_NOTICES.md': 't',
    'README.md': 'dropped',
    'package.json': '{}',
    'src/code.js': 'dropped',
    'skills/loose.md': 'dropped',
  })
  assert.deepEqual(treeOf(into), ['COPYING.txt', 'LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md',
    'alpha/SKILL.md', 'alpha/refs/a.md', 'beta/SKILL.md'])
})

test('fetchPlugin keeps run bits', async t => {
  const into = await fetched(t, { 'skills/a/SKILL.md': SKILL('a'), 'skills/a/run.sh': { text: '#!/bin/sh\n', mode: 0o755 } })
  assert.equal(lstatSync(join(into, 'a/run.sh')).mode & 0o111, 0o111)
  assert.equal(lstatSync(join(into, 'a/SKILL.md')).mode & 0o111, 0)
})

test('fetchPlugin finds the skills the manifest adds', async t => {
  const into = await fetched(t, {
    '.claude-plugin/plugin.json': JSON.stringify({ skills: ['./more', './single'] }),
    'more/one/SKILL.md': SKILL('one'),
    'more/two/SKILL.md': SKILL('two'),
    'single/SKILL.md': SKILL('single'),
    'single/notes.md': 'n',
    'skills/base/SKILL.md': SKILL('base'),
  })
  assert.deepEqual(treeOf(into), ['base/SKILL.md', 'one/SKILL.md', 'single/SKILL.md', 'single/notes.md', 'two/SKILL.md'])
})

test('fetchPlugin names a skill at the repo root by its frontmatter', async t => {
  const into = await fetched(t, {
    '.claude-plugin/plugin.json': JSON.stringify({ skills: ['.'] }),
    'SKILL.md': SKILL('rooted'),
  })
  assert.ok(existsSync(join(into, 'rooted/SKILL.md')))
})

test('fetchPlugin replaces what was in the target folder', async t => {
  const into = join(tempFolder(t), 'out')
  mkdirSync(into)
  writeFileSync(join(into, 'stale.md'), 'old')
  await fetchPlugin({ source: 'github:o/r', commit: COMMIT, into, download: downloading(tarballOf(t, { 'skills/a/SKILL.md': SKILL('a') })) })
  assert.deepEqual(treeOf(into), ['a/SKILL.md'])
})

const refused = (t, files, pattern) => assert.rejects(fetched(t, files), pattern)

test('fetchPlugin refuses a link in a skill, and a link as a licence', async t => {
  await refused(t, { 'skills/a/SKILL.md': SKILL('a'), 'skills/a/x': { link: '../../secret' } }, /skills\/a\/x.*link/)
  await refused(t, { 'skills/a/SKILL.md': SKILL('a'), 'LICENSE': { link: 'skills/a/SKILL.md' } }, /LICENSE.*link/)
})

test('a link outside what is kept is ignored', async t => {
  const into = await fetched(t, { 'skills/a/SKILL.md': SKILL('a'), 'docs/x': { link: '/etc/hosts' } })
  assert.deepEqual(treeOf(into), ['a/SKILL.md'])
})

test('fetchPlugin refuses two skills with one name, and a plugin with none', async t => {
  await refused(t, {
    '.claude-plugin/plugin.json': JSON.stringify({ skills: ['./more'] }),
    'skills/a/SKILL.md': SKILL('a'),
    'more/a/SKILL.md': SKILL('a'),
  }, /two skills are named a/)
  await refused(t, { 'README.md': 'x' }, /no skill/)
})

test('fetchPlugin refuses a source that is not github:<owner>/<repo>', async t => {
  for (const source of ['npm:left-pad', 'github:o', 'https://example.com/o/r', 'github:../x/y']) {
    await assert.rejects(fetchPlugin({ source, commit: COMMIT, into: join(tempFolder(t), 'o'), download: downloading(Buffer.alloc(0)) }),
      error => error.message.includes(source))
  }
})

test('fetchPlugin refuses a commit that is not 40 hex characters, and asks to download the right one', async t => {
  await assert.rejects(fetchPlugin({ source: 'github:o/r', commit: 'main', into: join(tempFolder(t), 'o'), download: downloading(Buffer.alloc(0)) }), /commit/)
  const asked = []
  await fetchPlugin({
    source: 'github:o/r', commit: COMMIT, into: join(tempFolder(t), 'o'),
    download: async request => { asked.push(request); return tarballOf(t, { 'skills/a/SKILL.md': SKILL('a') }) },
  })
  assert.deepEqual(asked, [{ source: 'github:o/r', commit: COMMIT }])
})

// ---- the config.json rewrite

const CONFIG_TEXT = `{
  "plugins": {
    "house-style": {},
    "tutor": {"needs": ["house-style"]},
    "multi": {
      "source": "github:o/m",
      "tag": "v2",
      "agents": ["codex", "pi"]
    }
  }
}
`

test('rewriteEntry replaces only the named entry, never a name inside another', () => {
  const text = rewriteEntry(CONFIG_TEXT, 'house-style', () => ({ commit: 'x' }))
  assert.equal(text, CONFIG_TEXT.replace('"house-style": {}', '"house-style": {"commit": "x"}'))
})

test('rewriteEntry keeps a one-line entry on one line and a multi-line one on many', () => {
  const one = rewriteEntry(CONFIG_TEXT, 'tutor', entry => ({ ...entry, commit: 'x' }))
  assert.equal(one, CONFIG_TEXT.replace('{"needs": ["house-style"]}', '{"needs": ["house-style"], "commit": "x"}'))
  const many = rewriteEntry(CONFIG_TEXT, 'multi', entry => ({ ...entry, commit: 'x' }))
  assert.equal(many, CONFIG_TEXT.replace('["codex", "pi"]\n', '["codex", "pi"],\n      "commit": "x"\n'))
})

test('rewriteEntry writes reasons one to a line, and a change that changes nothing keeps the text', () => {
  const text = rewriteEntry(CONFIG_TEXT, 'tutor', entry => ({ ...entry, accepted: { 'r f 1': 'why', 'r f 2': '' } }))
  assert.match(text, /"tutor": \{\n {6}"needs": \["house-style"\],\n {6}"accepted": \{\n {8}"r f 1": "why",\n {8}"r f 2": ""\n {6}\}\n {4}\},\n/)
  assert.equal(JSON.parse(text).plugins.tutor.accepted['r f 2'], '')
  assert.equal(rewriteEntry(CONFIG_TEXT, 'multi', entry => ({ ...entry })), CONFIG_TEXT)
})

test('commitOfTag prefers the commit an annotated tag peels to', () => {
  const listing = `${'1'.repeat(40)}\trefs/tags/v1\n${'2'.repeat(40)}\trefs/tags/v1^{}\n`
  assert.equal(commitOfTag(listing, 'v1'), '2'.repeat(40))
  assert.equal(commitOfTag(`${'3'.repeat(40)}\trefs/tags/v1\n`, 'v1'), '3'.repeat(40))
  assert.equal(commitOfTag('', 'v1'), undefined)
})
