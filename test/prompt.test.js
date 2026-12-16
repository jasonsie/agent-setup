import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { waitForEnter } from '../src/prompt.js'

function ask() {
  const input = new PassThrough()
  const output = new PassThrough()
  return { input, answer: waitForEnter({ input, output }) }
}

test('Enter says go on', async () => {
  const { input, answer } = ask()
  input.write('\n')
  assert.equal(await answer, true)
})

test('the end of input says stop', async () => {
  const { input, answer } = ask()
  input.end()
  assert.equal(await answer, false)
})
