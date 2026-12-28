import { test } from 'node:test'
import assert from 'node:assert/strict'
import { releaseVersion, newestFirst, isNewer, shownVersion } from '../src/releases.js'

test('a release tag is <name>--vX.Y.Z and nothing else', () => {
  assert.deepEqual(releaseVersion('zkfy', 'zkfy--v1.16.0'), [1, 16, 0])
  assert.deepEqual(releaseVersion('zkfy', 'zkfy--v0.0.0'), [0, 0, 0])
  for (const tag of ['v1.16.0', 'web--v1.16.0', 'zkfy--v1.16', 'zkfy--v1.16.0.1', 'zkfy--v1.16.0-rc.1',
    'zkfy--v1.16.0+1', 'zkfy--v1.02.0', 'zkfy--v01.2.0', 'xzkfy--v1.0.0', 'archive/zkfy--v1.0.0']) {
    assert.equal(releaseVersion('zkfy', tag), null, tag)
  }
})

test('a plugin name is compared as plain text', () => {
  assert.deepEqual(releaseVersion('a.b', 'a.b--v1.0.0'), [1, 0, 0])
  assert.equal(releaseVersion('a.b', 'axb--v1.0.0'), null)
})

test('newestFirst keeps the release tags of one plugin, newest first', () => {
  assert.deepEqual(newestFirst('zkfy', ['zkfy--v1.9.2', 'zkfy--v1.10.0', 'zkfy--v1.11.0-rc.1', 'v2.0.0', 'archive/x', 'web--v9.0.0']),
    ['zkfy--v1.10.0', 'zkfy--v1.9.2'])
  assert.deepEqual(newestFirst('zkfy', ['zkfy--v2.0.0', 'zkfy--v10.0.0', 'zkfy--v2.0.10', 'zkfy--v2.0.9']),
    ['zkfy--v10.0.0', 'zkfy--v2.0.10', 'zkfy--v2.0.9', 'zkfy--v2.0.0'])
})

test('isNewer compares two release tags of one plugin', () => {
  assert.equal(isNewer('zkfy', 'zkfy--v1.10.0', 'zkfy--v1.9.2'), true)
  assert.equal(isNewer('zkfy', 'zkfy--v1.9.2', 'zkfy--v1.10.0'), false)
  assert.equal(isNewer('zkfy', 'zkfy--v1.9.2', 'zkfy--v1.9.2'), false)
  assert.equal(isNewer('zkfy', 'zkfy--v1.9.2', 'v1'), false)
  assert.equal(isNewer('zkfy', 'v2', 'zkfy--v1.9.2'), false)
  assert.equal(isNewer('zkfy', 'zkfy--v1.9.2', undefined), false)
})

test('shownVersion shortens a release tag and leaves any other as it is', () => {
  assert.equal(shownVersion('zkfy', 'zkfy--v1.16.0'), '1.16.0')
  assert.equal(shownVersion('zkfy', 'v1'), 'v1')
})
