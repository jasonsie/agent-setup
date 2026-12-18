import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mergeCodexHooks } from '../src/codexHooks.js'
import { Unreadable } from '../src/settings.js'

const group = (command, extra = {}) => ({ ...extra, hooks: [{ type: 'command', command }] })
const PRE = group('~/.local/bin/flow hook pre || true', { matcher: 'Edit|Write|Bash' })
const STOP = group('~/.local/bin/flow hook stop || true')
const FLOW = { hooks: { PreToolUse: [PRE], Stop: [STOP] } }
// Herdr writes its keys sorted; a person may write theirs any way.
const HERDR = { hooks: [{ command: "bash '~/.codex/herdr-agent-state.sh' session", timeout: 10, type: 'command' }] }
const HAND = group('echo mine', { matcher: 'Bash' })
const written = data => JSON.stringify(data, null, 2) + '\n'
const hooksOf = text => JSON.parse(text).hooks

test('an empty file gets the plugin\'s groups, and they are claimed', () => {
  for (const text of ['', '  \n', '{}']) {
    const merged = mergeCodexHooks(text, { flow: FLOW }, {})
    assert.deepEqual(hooksOf(merged.text), FLOW.hooks)
    assert.deepEqual(merged.claimed, { flow: FLOW.hooks })
    assert.deepEqual(merged.left, [])
    assert.ok(merged.text.endsWith('}\n'))
  }
})

// Codex ties a hook's trust to its place in the file, so what is there keeps its index and ours go last.
test('entries that are not ours keep their place and their text, and ours are appended', () => {
  const before = written({ hooks: { SessionStart: [HERDR], PreToolUse: [HAND], Stop: [HAND, HERDR] }, other: { kept: true } })
  const merged = mergeCodexHooks(before, { flow: FLOW }, {})
  const after = JSON.parse(merged.text)
  assert.deepEqual(after.hooks.SessionStart, [HERDR])
  assert.deepEqual(after.hooks.PreToolUse, [HAND, PRE])
  assert.deepEqual(after.hooks.Stop, [HAND, HERDR, STOP])
  assert.deepEqual(after.other, { kept: true })
  assert.deepEqual(Object.keys(after.hooks), ['SessionStart', 'PreToolUse', 'Stop'])
  const herdrText = JSON.stringify(HERDR, null, 2).split('\n').map(line => `      ${line}`).join('\n')
  assert.ok(before.includes(herdrText) && merged.text.includes(herdrText), 'Herdr\'s entry is the same bytes')
})

test('a second merge changes nothing', () => {
  const first = mergeCodexHooks(written({ hooks: { Stop: [HERDR] } }), { flow: FLOW }, {})
  const second = mergeCodexHooks(first.text, { flow: FLOW }, first.claimed)
  assert.equal(second.text, first.text)
  assert.deepEqual(second.claimed, first.claimed)
})

test('a file that already says the same in another layout is not rewritten', () => {
  const tabs = JSON.stringify({ hooks: { PreToolUse: [PRE], Stop: [STOP] } }, null, '\t')
  const merged = mergeCodexHooks(tabs, { flow: FLOW }, { flow: FLOW.hooks })
  assert.equal(merged.text, tabs)
})

test('a group that is already there and not ours is not added, not claimed and never removed', () => {
  const before = written({ hooks: { Stop: [STOP] } })
  const merged = mergeCodexHooks(before, { flow: FLOW }, {})
  assert.deepEqual(hooksOf(merged.text).Stop, [STOP])
  assert.deepEqual(merged.claimed, { flow: { PreToolUse: [PRE] } })
  const gone = mergeCodexHooks(merged.text, {}, merged.claimed)
  assert.deepEqual(hooksOf(gone.text), { Stop: [STOP] })
  assert.deepEqual(gone.claimed, {})
})

test('a changed hook takes the place of the one it replaces, and the unchanged one keeps its place', () => {
  const first = mergeCodexHooks(written({ hooks: { PreToolUse: [HAND] } }), { flow: FLOW }, {})
  const slower = group('~/.local/bin/flow hook stop --slow || true')
  const next = { hooks: { PreToolUse: [PRE], Stop: [slower], SessionEnd: [STOP] } }
  const second = mergeCodexHooks(first.text, { flow: next }, first.claimed)
  assert.deepEqual(hooksOf(second.text), { PreToolUse: [HAND, PRE], Stop: [slower], SessionEnd: [STOP] })
  assert.deepEqual(second.claimed, { flow: next.hooks })
})

// Codex keys a hook's trust by event, group index and hook index: a group that moves must be trusted again.
test('a plugin\'s changed group leaves every other group where it was, another plugin\'s and Herdr\'s included', () => {
  const ZK = group('~/.local/bin/zk-hook guard || true', { matcher: '^(Write|Edit)$' })
  const PRE_2 = group('~/.local/bin/flow hook pre || true', { matcher: 'Edit|Write|Bash|apply_patch' })
  const wanted = { flow: FLOW, zk: { hooks: { PreToolUse: [ZK] } } }
  const first = mergeCodexHooks('', wanted, {})
  const withHerdr = written({ hooks: { ...hooksOf(first.text), PreToolUse: [...hooksOf(first.text).PreToolUse, HERDR] } })
  assert.deepEqual(hooksOf(withHerdr).PreToolUse, [PRE, ZK, HERDR])
  const changed = mergeCodexHooks(withHerdr, { ...wanted, flow: { hooks: { ...FLOW.hooks, PreToolUse: [PRE_2] } } }, first.claimed)
  assert.deepEqual(hooksOf(changed.text).PreToolUse, [PRE_2, ZK, HERDR])
  const grown = mergeCodexHooks(changed.text, { ...wanted, flow: { hooks: { ...FLOW.hooks, PreToolUse: [PRE_2, PRE] } } }, changed.claimed)
  assert.deepEqual(hooksOf(grown.text).PreToolUse, [PRE_2, ZK, HERDR, PRE])
  const shrunk = mergeCodexHooks(grown.text, wanted, grown.claimed)
  assert.deepEqual(hooksOf(shrunk.text).PreToolUse, [ZK, HERDR, PRE], 'only a group taken away for good moves the ones after it')
})

test('a plugin that leaves takes only its own groups, and an event it emptied', () => {
  const zk = { hooks: { PreToolUse: [group('~/.local/bin/zk guard || true', { matcher: '^(Write|Edit)$', description: 'guard' })] } }
  const both = mergeCodexHooks(written({ hooks: { SessionStart: [HERDR], Stop: [HAND] } }), { flow: FLOW, zk }, {})
  assert.deepEqual(hooksOf(both.text).PreToolUse, [PRE, zk.hooks.PreToolUse[0]])
  const withoutFlow = mergeCodexHooks(both.text, { zk }, both.claimed)
  assert.deepEqual(hooksOf(withoutFlow.text), { SessionStart: [HERDR], Stop: [HAND], PreToolUse: zk.hooks.PreToolUse })
  assert.deepEqual(withoutFlow.claimed, { zk: zk.hooks })
  const none = mergeCodexHooks(withoutFlow.text, {}, withoutFlow.claimed)
  assert.deepEqual(hooksOf(none.text), { SessionStart: [HERDR], Stop: [HAND] })
  assert.deepEqual(none.claimed, {})
})

test('a claimed group the device deleted comes back; one it edited is no longer ours', () => {
  const first = mergeCodexHooks('', { flow: FLOW }, {})
  const deleted = written({ hooks: { PreToolUse: [PRE] } })
  assert.deepEqual(hooksOf(mergeCodexHooks(deleted, { flow: FLOW }, first.claimed).text), FLOW.hooks)
  const edited = { ...STOP, hooks: [{ ...STOP.hooks[0], timeout: 99 }] }
  const leaves = mergeCodexHooks(written({ hooks: { PreToolUse: [PRE], Stop: [edited] } }), {}, first.claimed)
  assert.deepEqual(hooksOf(leaves.text), { Stop: [edited] })
})

test('a device\'s own empty event list is not taken away', () => {
  const merged = mergeCodexHooks(written({ hooks: { PostToolUse: [] } }), { flow: FLOW }, {})
  assert.deepEqual(hooksOf(merged.text).PostToolUse, [])
})

test('the same group listed twice by a plugin goes in once', () => {
  const twice = { hooks: { Stop: [STOP, STOP] } }
  const first = mergeCodexHooks('', { flow: twice }, {})
  assert.deepEqual(hooksOf(first.text), { Stop: [STOP] })
  const second = mergeCodexHooks(first.text, { flow: twice }, first.claimed)
  assert.equal(second.text, first.text)
  assert.deepEqual(second.claimed, first.claimed)
})

test('what the merge returns shares nothing with what it was given', () => {
  const merged = mergeCodexHooks('', { flow: FLOW }, {})
  merged.claimed.flow.Stop[0].hooks[0].command = 'changed'
  assert.equal(STOP.hooks[0].command, '~/.local/bin/flow hook stop || true')
})

test('a hooks file that cannot be read as Codex\'s is refused, not rewritten', () => {
  for (const text of ['{ not json', '[]', '{"hooks": []}', '{"hooks": {"Stop": {}}}', '{"hooks": {"Stop": ["x"]}}']) {
    assert.throws(() => mergeCodexHooks(text, { flow: FLOW }, {}), Unreadable, text)
  }
})

test('a plugin whose hooks are in another shape is named, and the others are merged', () => {
  for (const wrong of [[], { hooks: [] }, { hooks: { Stop: 'x' } }, { hooks: { Stop: [{ matcher: 'x' }] } }, JSON.parse('{"hooks": {"__proto__": []}}')]) {
    const merged = mergeCodexHooks('', { bad: wrong, flow: FLOW }, { bad: { Stop: [HAND] } })
    assert.deepEqual(hooksOf(merged.text), FLOW.hooks, JSON.stringify(wrong))
    assert.deepEqual(merged.left.map(one => one.plugin), ['bad'])
    assert.match(merged.left[0].why, /hooks\/codex\.json/)
    assert.deepEqual(merged.claimed.bad, { Stop: [HAND] })
  }
})

test('an event named like a built-in property is read as any other', () => {
  const hook = { hooks: [{ type: 'command', command: 'x' }] }
  const { text } = mergeCodexHooks('', { p: { hooks: { constructor: [hook], toString: [hook] } } })
  assert.deepEqual(JSON.parse(text).hooks, { constructor: [hook], toString: [hook] })
})
