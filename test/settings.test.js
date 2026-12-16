import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parse } from '../vendor/smol-toml/dist/index.js'
import { readKeys, editKeys, holds, Unreadable } from '../src/settings.js'

const CODEX = `model = "gpt"
# keep this comment
approval_policy = "on-request"

[tui]
theme = "dark" # trailing comment
`

// smol-toml returns objects without a prototype; deepStrictEqual wants plain ones.
const plain = (value) => JSON.parse(JSON.stringify(value))

const CONTEXT7 = { command: 'npx', args: ['-y', '@upstash/context7-mcp'] }

test('toml: a new top-level key lands before the first table, other lines untouched', () => {
  const out = editKeys(CODEX, 'toml', [{ at: ['sandbox_mode'], value: 'workspace-write' }])
  assert.equal(
    out,
    `model = "gpt"
# keep this comment
approval_policy = "on-request"
sandbox_mode = "workspace-write"

[tui]
theme = "dark" # trailing comment
`,
  )
})

test('toml: an existing key is replaced in place', () => {
  const out = editKeys(CODEX, 'toml', [{ at: ['model'], value: 'other' }])
  assert.equal(out, CODEX.replace('model = "gpt"', 'model = "other"'))
})

test('toml: a key in an existing table lands at the end of that table', () => {
  const out = editKeys(CODEX, 'toml', [{ at: ['tui', 'notifications'], value: true }])
  assert.equal(out, CODEX + 'notifications = true\n')
})

test('toml: a key in a missing table creates it at the end', () => {
  const out = editKeys('a = 1\n', 'toml', [{ at: ['tui', 'theme'], value: 'dark' }])
  assert.equal(out, 'a = 1\n\n[tui]\ntheme = "dark"\n')
})

test('toml: setting then removing a table gives the original text', () => {
  const original = CODEX
  const added = editKeys(original, 'toml', [{ at: ['mcp_servers', 'context7'], value: CONTEXT7 }])
  assert.deepEqual(plain(readKeys(added, 'toml').mcp_servers.context7), CONTEXT7)
  assert.equal(
    added,
    original + '\n[mcp_servers.context7]\ncommand = "npx"\nargs = ["-y", "@upstash/context7-mcp"]\n',
  )
  assert.equal(editKeys(added, 'toml', [{ at: ['mcp_servers', 'context7'], remove: true }]), original)
})

test('toml: setting a table replaces the one already there', () => {
  const text = 'a = 1\n\n[mcp_servers.context7]\ncommand = "old"\n\n[tui]\ntheme = "dark"\n'
  const out = editKeys(text, 'toml', [{ at: ['mcp_servers', 'context7'], value: CONTEXT7 }])
  assert.deepEqual(plain(readKeys(out, 'toml').mcp_servers.context7), CONTEXT7)
  assert.equal(readKeys(out, 'toml').tui.theme, 'dark')
})

test('toml: removing a key drops only its line', () => {
  assert.equal(editKeys(CODEX, 'toml', [{ at: ['model'], remove: true }]), CODEX.replace('model = "gpt"\n', ''))
})

test('toml: removing what is not there changes nothing', () => {
  assert.equal(editKeys(CODEX, 'toml', [{ at: ['nope'], remove: true }]), CODEX)
  assert.equal(editKeys(CODEX, 'toml', [{ at: ['nope', 'deeper'], remove: true }]), CODEX)
})

test('toml: a model line inside a """ string is not touched', () => {
  const text = 'note = """\nmodel = "x"\n[tui]\n"""\n\n[tui]\ntheme = "dark"\n'
  const out = editKeys(text, 'toml', [{ at: ['model'], value: 'real' }])
  const parsed = readKeys(out, 'toml')
  assert.equal(parsed.note, 'model = "x"\n[tui]\n')
  assert.equal(parsed.model, 'real')
  assert.equal(out, 'note = """\nmodel = "x"\n[tui]\n"""\nmodel = "real"\n\n[tui]\ntheme = "dark"\n')
})

test('toml: a value spanning lines cannot be replaced, and the error names the key', () => {
  const array = 'list = [\n  "a",\n  "b",\n]\n'
  assert.throws(() => editKeys(array, 'toml', [{ at: ['list'], value: ['c'] }]), (error) => {
    assert.ok(error instanceof Unreadable)
    assert.match(error.message, /list/)
    assert.doesNotMatch(error.message, /\n/)
    return true
  })
  const string = 'text = """\nline\n"""\n'
  assert.throws(() => editKeys(string, 'toml', [{ at: ['text'], value: 'x' }]), (error) => {
    assert.ok(error instanceof Unreadable)
    assert.match(error.message, /text/)
    return true
  })
})

test('toml: a value spanning lines cannot be removed, and the error names the key', () => {
  assert.throws(
    () => editKeys('list = [\n  "a",\n]\n', 'toml', [{ at: ['list'], remove: true }]),
    (error) => error instanceof Unreadable && /list/.test(error.message),
  )
})

test('toml: strings are written as basic strings with escapes', () => {
  const value = 'say "hi"\\ \t\n\u0001 é'
  const out = editKeys('', 'toml', [{ at: ['s'], value }])
  assert.equal(readKeys(out, 'toml').s, value)
  assert.equal(out.split('\n').length, 2)
})

test('toml: writes boolean, integer and array of strings', () => {
  const out = editKeys('', 'toml', [
    { at: ['flag'], value: false },
    { at: ['count'], value: -3 },
    { at: ['list'], value: ['a', 'b'] },
    { at: ['empty'], value: [] },
  ])
  assert.deepEqual(plain(readKeys(out, 'toml')), { flag: false, count: -3, list: ['a', 'b'], empty: [] })
})

test('toml: a value of another kind throws Unreadable naming the key', () => {
  for (const value of [1.5, null, undefined, [1, 2], ['a', 3], () => {}]) {
    assert.throws(
      () => editKeys('', 'toml', [{ at: ['tui', 'odd'], value }]),
      (error) => error instanceof Unreadable && /tui\.odd/.test(error.message),
    )
  }
  assert.throws(
    () => editKeys('', 'toml', [{ at: ['t'], value: { inner: { deeper: 1 } } }]),
    (error) => error instanceof Unreadable && /t\.inner/.test(error.message),
  )
})

test('toml: edits apply in order', () => {
  const out = editKeys('', 'toml', [
    { at: ['a'], value: 1 },
    { at: ['a'], value: 2 },
    { at: ['b'], value: 3 },
    { at: ['b'], remove: true },
  ])
  assert.equal(out, 'a = 2\n')
})

test('toml: a text edit that does not give the expected data throws Unreadable', () => {
  const dotted = 'tui.theme = "dark"\n\n[tui]\nx = 1\n'
  assert.throws(() => editKeys(dotted, 'toml', [{ at: ['a'], value: 1 }]), Unreadable)
  const inline = 'tui = { theme = "dark" }\n'
  assert.throws(() => editKeys(inline, 'toml', [{ at: ['tui', 'x'], value: 1 }]), Unreadable)
})

test('toml: broken text throws Unreadable with a one-line reason', () => {
  for (const run of [() => readKeys('a = \n[', 'toml'), () => editKeys('a = \n[', 'toml', [{ at: ['b'], value: 1 }])]) {
    assert.throws(run, (error) => error instanceof Unreadable && !/\n/.test(error.message))
  }
})

test('toml: readKeys returns the parsed keys', () => {
  assert.deepEqual(plain(readKeys(CODEX, 'toml')), plain(parse(CODEX)))
  assert.equal(readKeys(CODEX, 'toml').tui.theme, 'dark')
})

test('json: a nested key is set, other keys and their order stay, 2-space indent', () => {
  const text = '{"b":1,"env":{"X":"1"},"a":[1,2]}'
  const out = editKeys(text, 'json', [{ at: ['env', 'Y'], value: '2' }])
  assert.equal(out, '{\n  "b": 1,\n  "env": {\n    "X": "1",\n    "Y": "2"\n  },\n  "a": [\n    1,\n    2\n  ]\n}\n')
})

test('json: a new key goes at the end, and missing parents are made', () => {
  const out = editKeys('{"z":1,"a":2}', 'json', [{ at: ['m', 'n'], value: true }, { at: ['b'], value: 'x' }])
  assert.deepEqual(Object.keys(JSON.parse(out)), ['z', 'a', 'm', 'b'])
  assert.deepEqual(JSON.parse(out).m, { n: true })
})

test('json: removing a key keeps the rest; removing what is absent changes nothing', () => {
  const text = '{\n  "a": 1,\n  "b": {\n    "c": 2\n  }\n}\n'
  assert.equal(editKeys(text, 'json', [{ at: ['b', 'c'], remove: true }]), '{\n  "a": 1,\n  "b": {}\n}\n')
  assert.equal(editKeys(text, 'json', [{ at: ['x', 'y'], remove: true }]), text)
})

test('json: an empty file is an empty object', () => {
  assert.equal(editKeys('', 'json', [{ at: ['a'], value: 1 }]), '{\n  "a": 1\n}\n')
})

test('json: a parent that is not an object throws Unreadable naming the key', () => {
  assert.throws(
    () => editKeys('{"a":1}', 'json', [{ at: ['a', 'b'], value: 1 }]),
    (error) => error instanceof Unreadable && /a\.b/.test(error.message),
  )
})

test('json: comments, broken text or a non-object throw Unreadable', () => {
  for (const text of ['{\n // note\n "a": 1\n}', '{"a":', '[]', 'null', '"x"', '3']) {
    assert.throws(() => readKeys(text, 'json'), (error) => error instanceof Unreadable && !/\n/.test(error.message), text)
    assert.throws(() => editKeys(text, 'json', [{ at: ['a'], value: 1 }]), Unreadable, text)
  }
})

test('an unknown format throws Unreadable', () => {
  assert.throws(() => readKeys('{}', 'yaml'), Unreadable)
})

test('holds: extra fields are fine, other values are not', () => {
  assert.equal(holds({ type: 'stdio', command: 'npx' }, { command: 'npx' }), true)
  assert.equal(holds(1, true), false)
  assert.equal(holds(true, true), true)
  assert.equal(holds({ a: { b: 1, c: 2 } }, { a: { b: 1 } }), true)
  assert.equal(holds({ a: { b: 1 } }, { a: { b: 2 } }), false)
  assert.equal(holds({}, { a: 1 }), false)
  assert.equal(holds([1], { a: 1 }), false)
  assert.equal(holds(null, { a: 1 }), false)
  assert.equal(holds({ args: ['-y', 'x'] }, { args: ['-y', 'x'] }), true)
  assert.equal(holds({ args: ['-y', 'x', 'extra'] }, { args: ['-y', 'x'] }), false)
  assert.equal(holds({ n: 1 }, { n: '1' }), false)
})

const WITH_PROJECTS = `model = "old"
approval_policy = "never"

[tui]
theme = "dark"

[projects."/a/é b:c~d@e"]
trust_level = "trusted"

[projects.'/lit/eral']
trust_level = "trusted"
`

test('toml: headers with quoted keys end the section above them', () => {
  const out = editKeys(WITH_PROJECTS, 'toml', [{ at: ['sandbox_mode'], value: 'workspace-write' }])
  assert.equal(out, WITH_PROJECTS.replace('approval_policy = "never"\n', 'approval_policy = "never"\nsandbox_mode = "workspace-write"\n'))
  const tui = editKeys(WITH_PROJECTS, 'toml', [{ at: ['tui', 'notifications'], value: true }])
  assert.equal(tui, WITH_PROJECTS.replace('theme = "dark"\n', 'theme = "dark"\nnotifications = true\n'))
})

test('toml: the codex batch succeeds on a file with a projects table', () => {
  const out = editKeys(WITH_PROJECTS, 'toml', [
    { at: ['approval_policy'], value: 'on-request' },
    { at: ['sandbox_mode'], value: 'workspace-write' },
    { at: ['model'], value: 'gpt-6-luna' },
    { at: ['model_reasoning_effort'], value: 'xhigh' },
  ])
  const parsed = readKeys(out, 'toml')
  assert.equal(parsed.model, 'gpt-6-luna')
  assert.equal(parsed.model_reasoning_effort, 'xhigh')
  assert.equal(out.slice(out.indexOf('[tui]')), WITH_PROJECTS.slice(WITH_PROJECTS.indexOf('[tui]')))
})

test('toml: setting and removing a table above a projects table leaves it alone', () => {
  const text = 'a = 1\n\n[mcp_servers.context7]\ncommand = "old"\n\n[projects."/x/y"]\ntrust_level = "trusted"\n'
  const set = editKeys(text, 'toml', [{ at: ['mcp_servers', 'context7'], value: CONTEXT7 }])
  assert.deepEqual(plain(readKeys(set, 'toml').projects['/x/y']), { trust_level: 'trusted' })
  assert.ok(set.includes('[projects."/x/y"]\ntrust_level = "trusted"\n'))
  assert.equal(
    editKeys(text, 'toml', [{ at: ['mcp_servers', 'context7'], remove: true }]),
    'a = 1\n\n[projects."/x/y"]\ntrust_level = "trusted"\n',
  )
})

test('toml: a comment that introduces the next table survives a set and a remove', () => {
  const text = 'a = 1\n\n[mcp_servers.context7]\ncommand = "old"\n\n# my tui prefs\n[tui]\ntheme = "dark"\n'
  const set = editKeys(text, 'toml', [{ at: ['mcp_servers', 'context7'], value: CONTEXT7 }])
  assert.ok(set.includes('# my tui prefs\n[tui]\ntheme = "dark"\n'))
  assert.equal(
    editKeys(text, 'toml', [{ at: ['mcp_servers', 'context7'], remove: true }]),
    'a = 1\n\n# my tui prefs\n[tui]\ntheme = "dark"\n',
  )
})
