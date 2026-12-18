import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempFolder } from './helpers.js'

const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`

// Programs named like the agents' commands, in a folder of their own. Each logs `<name> <arguments>` to one file and
// exits 0. failOn(name, text) makes that program exit 1 when its arguments hold the text; heal(name) ends that.
export function fakeAgents(names = ['claude', 'codex', 'pi', 'agy']) {
  const bin = tempFolder('agents')
  const log = join(bin, 'calls.log')
  const failFile = (name) => join(bin, `${name}.fails`)
  for (const name of names) {
    const program = join(bin, name)
    writeFileSync(program, [
      '#!/bin/sh',
      `printf '%s\\n' "${name} $*" >> ${quoted(log)}`,
      `if [ -f ${quoted(failFile(name))} ]; then`,
      // Only what the shell has built in: a test's PATH may hold nothing else.
      `  IFS= read -r text < ${quoted(failFile(name))}`,
      `  case "$*" in *"$text"*) echo 'failing on purpose' >&2; exit 1 ;; esac`,
      'fi',
      'exit 0',
      '',
    ].join('\n'))
    chmodSync(program, 0o755)
  }
  return {
    bin,
    calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []),
    forget: () => rmSync(log, { force: true }),
    failOn: (name, text) => writeFileSync(failFile(name), `${text}\n`),
    heal: (name) => rmSync(failFile(name), { force: true }),
  }
}
