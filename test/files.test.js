import assert from 'node:assert/strict'
import { lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { linkAbove, look, moveAside, copyAside, removeAny, fingerprint, treeChecksum, writeFileAtomic, makeFolders } from '../src/files.js'
import { put, runnable, tempFolder } from './helpers.js'

test('treeChecksum starts with sha256-tree: and repeats for the same files', () => {
  const folder = tempFolder()
  put(folder, { 'a.md': 'one', 'sub/b.md': 'two' })
  assert.match(treeChecksum(folder), /^sha256-tree:[0-9a-f]{64}$/)
  assert.equal(treeChecksum(folder), treeChecksum(folder))
})

test('treeChecksum changes with a byte, a name or the run bit', () => {
  const folder = tempFolder()
  put(folder, { 'a.sh': 'echo' })
  const before = treeChecksum(folder)
  runnable(join(folder, 'a.sh'))
  const withRunBit = treeChecksum(folder)
  assert.notEqual(withRunBit, before)
  writeFileSync(join(folder, 'a.sh'), 'echo!')
  assert.notEqual(treeChecksum(folder), withRunBit)
  const renamed = tempFolder()
  put(renamed, { 'b.sh': 'echo!' })
  runnable(join(renamed, 'b.sh'))
  assert.notEqual(treeChecksum(renamed), treeChecksum(folder))
})

test('treeChecksum skips .DS_Store files and __pycache__ folders', () => {
  const folder = tempFolder()
  put(folder, { 'a.md': 'one' })
  const before = treeChecksum(folder)
  put(folder, { '.DS_Store': 'x', 'sub/.DS_Store': 'y', 'scripts/__pycache__/m.pyc': 'z' })
  assert.equal(treeChecksum(folder), before)
})

test('treeChecksum throws on a link inside', () => {
  const folder = tempFolder()
  put(folder, { 'a.md': 'one' })
  symlinkSync(join(folder, 'a.md'), join(folder, 'b.md'))
  assert.throws(() => treeChecksum(folder), /is a link/)
})

test('look and fingerprint tell absent, file, link and folder apart', () => {
  const folder = tempFolder()
  put(folder, { 'f.txt': 'x' })
  mkdirSync(join(folder, 'd'))
  symlinkSync('/nowhere', join(folder, 'l'))
  assert.equal(fingerprint(look(join(folder, 'nothing'))), 'absent')
  assert.match(fingerprint(look(join(folder, 'f.txt'))), /^file:[0-9a-f]{64}$/)
  assert.equal(fingerprint(look(join(folder, 'l'))), 'link:/nowhere')
  assert.equal(fingerprint(look(join(folder, 'd'))), 'dir')
})

test('linkAbove names a link between home and the path, not a missing folder', () => {
  const home = tempFolder('home')
  const elsewhere = tempFolder('elsewhere')
  symlinkSync(elsewhere, join(home, '.claude'))
  assert.match(linkAbove(home, join(home, '.claude/skills/x')), /\.claude is a link/)
  assert.equal(linkAbove(home, join(home, '.codex/AGENTS.md')), null)
  put(home, { 'file': 'x' })
  assert.match(linkAbove(home, join(home, 'file/inner')), /is not a folder/)
})

test('writeFileAtomic sets the mode and leaves no temporary file', () => {
  const home = tempFolder('home')
  writeFileAtomic(join(home, 'run.sh'), Buffer.from('x'), 0o755)
  assert.equal(lstatSync(join(home, 'run.sh')).mode & 0o777, 0o755)
  assert.deepEqual(readdirSync(home), ['run.sh'])
  assert.equal(readFileSync(join(home, 'run.sh'), 'utf8'), 'x')
})

test('makeFolders returns what it created, outermost first', () => {
  const home = tempFolder('home')
  mkdirSync(join(home, 'a'))
  assert.deepEqual(makeFolders(home, join(home, 'a/b/c')), [join(home, 'a/b'), join(home, 'a/b/c')])
  assert.deepEqual(makeFolders(home, join(home, 'a/b/c')), [])
})

test('removeAny removes a link whose target is missing, a file and a folder', () => {
  const home = tempFolder('home')
  put(home, { 'f': 'x', 'd/inner': 'y' })
  symlinkSync('/nowhere', join(home, 'l'))
  for (const name of ['l', 'f', 'd', 'absent']) removeAny(join(home, name))
  assert.deepEqual(readdirSync(home), [])
})

test('moveAside and copyAside refuse to land on an existing path', () => {
  const home = tempFolder('home')
  put(home, { 'a': 'x', 'taken': 'y' })
  assert.throws(() => moveAside(join(home, 'a'), join(home, 'taken')), /already exists/)
  assert.throws(() => copyAside(join(home, 'a'), join(home, 'taken')), /already exists/)
  assert.equal(readFileSync(join(home, 'taken'), 'utf8'), 'y')
})
