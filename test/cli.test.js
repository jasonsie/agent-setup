import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync,
  symlinkSync, truncateSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fetchPlugin } from '../src/approve.js'
import { build } from '../src/bundle.js'
import { treeChecksum } from '../src/files.js'
import { fakeAgents } from './fakeAgents.js'
import { fakeClaude, put, snapshot, tempFolder } from './helpers.js'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..')
const NODE = process.execPath

// A source folder as a git checkout would be: the tool's code, plus a small default of our own plugins.
function makeSource({ rules = 'rules v1\n', claudeModel = 'opus', extraConfig = {} } = {}) {
  const root = tempFolder('source')
  for (const name of ['bin', 'src', 'vendor', 'package.json']) cpSync(join(REPO, name), join(root, name), { recursive: true })
  put(root, {
    'config/config.json': JSON.stringify({
      settings: { 'claude-code': { model: claudeModel } }, mcp: {}, plugins: { 'house-style': {} }, ...extraConfig,
    }),
    'config/dotfiles.json': JSON.stringify({ ghostty: '~/.config/ghostty' }),
    'config/rules.md': rules,
    'dotfiles/ghostty/config': 'font-size = 14\n',
    'plugins/house-style/SKILL.md': '---\nname: house-style\n---\nText\n',
    'plugins/house-style/scripts/run.sh': '#!/bin/sh\necho hi\n',
  })
  chmodSync(join(root, 'plugins/house-style/scripts/run.sh'), 0o755)
  return root
}

async function makeBundle(source, version = '1.0.0', download, listReleases, print = () => {}) {
  const out = join(tempFolder('bundle'), 'agent-setup.tgz')
  await build({ root: source, version, out, print, ...(download && { download }), ...(listReleases && { listReleases }) })
  return out
}

function unpack(bundle) {
  const folder = tempFolder('unpacked')
  execFileSync('tar', ['-xzf', bundle, '-C', folder])
  return join(folder, 'package')
}

function toolsOn(names) {
  const folder = tempFolder('path')
  // GNU tar runs gzip as its own program for -z.
  const found = {
    node: NODE,
    tar: execFileSync('which', ['tar'], { encoding: 'utf8' }).trim(),
    gzip: execFileSync('which', ['gzip'], { encoding: 'utf8' }).trim(),
    npm: execFileSync('which', ['npm'], { encoding: 'utf8' }).trim(),
  }
  for (const name of names) symlinkSync(found[name], join(folder, name))
  return folder
}

function makeDevice({ npm = true, home: given } = {}) {
  const home = given ?? join(tempFolder('home'), 'my home')
  mkdirSync(home, { recursive: true })
  const path = [toolsOn(npm ? ['node', 'tar', 'gzip', 'npm'] : ['node', 'tar', 'gzip']), join(home, '.local/bin')].join(':')
  return { home, path }
}

function agentSetup(device, args, { bundle, tool, fetched, env } = {}) {
  const result = spawnSync(tool ?? join(device.home, '.local/bin/agent-setup'), args, {
    encoding: 'utf8',
    env: {
      HOME: device.home, PATH: device.path, TMPDIR: process.env.TMPDIR ?? '/tmp',
      ...(bundle && { AGENT_SETUP_BUNDLE: bundle }), ...(fetched && { AGENT_SETUP_FETCHED: '1' }), ...env,
    },
  })
  return { code: result.status, out: result.stdout, err: result.stderr, both: result.stdout + result.stderr }
}

const fromCheckout = (device, source, args, bundle, env) =>
  agentSetup(device, args, { bundle, tool: join(source, 'bin/agent-setup.js'), env })

const share = (device) => join(device.home, '.local/share/agent-setup')
const current = (device) => readlinkSync(join(share(device), 'current'))
const claudeRules = (device) => readFileSync(join(device.home, '.claude/CLAUDE.md'), 'utf8')
const stateOf = (device) => JSON.parse(readFileSync(join(device.home, '.local/state/agent-setup/state.json'), 'utf8'))
const withClaude = (device, claude) => ({ ...device, path: `${claude.bin}:${device.path}` })

async function installed({ rules } = {}) {
  const source = makeSource({ rules })
  const bundle = await makeBundle(source)
  const device = makeDevice()
  const first = fromCheckout(device, source, [], bundle)
  assert.equal(first.code, 0, first.both)
  return { source, bundle, device }
}

test('first run from a git copy downloads the bundle, sets up, and then has nothing to do', async () => {
  const source = makeSource()
  const bundle = await makeBundle(source)
  const device = makeDevice()
  const first = fromCheckout(device, source, [], bundle)
  assert.equal(first.code, 0, first.both)
  assert.equal(claudeRules(device), 'rules v1\n')
  assert.equal(readFileSync(join(device.home, '.config/ghostty/config'), 'utf8'), 'font-size = 14\n')
  const before = current(device)
  const second = agentSetup(device, [])
  assert.equal(second.code, 0, second.both)
  assert.match(second.out, /nothing to do/)
  assert.equal(current(device), before)
})

test('an unpacked bundle with no npm on PATH sets up without a download', async () => {
  const bundle = await makeBundle(makeSource())
  const device = makeDevice({ npm: false })
  const first = agentSetup(device, [], { tool: join(unpack(bundle), 'bin/agent-setup.js') })
  assert.equal(first.code, 0, first.both)
  assert.equal(claudeRules(device), 'rules v1\n')
  const second = agentSetup(device, [])
  assert.equal(second.code, 0, second.both)
  assert.match(second.out, /nothing to do/)
})

// Review M4: what running a skill leaves behind stays out of the bundle.
test('build leaves .DS_Store files and __pycache__ folders of your own plugins out of the bundle', async () => {
  const source = makeSource()
  put(source, { 'plugins/house-style/.DS_Store': 'x', 'plugins/house-style/scripts/__pycache__/run.cpython-312.pyc': 'x' })
  const folder = unpack(await makeBundle(source))
  assert.ok(!existsSync(join(folder, 'plugins/house-style/.DS_Store')))
  assert.ok(!existsSync(join(folder, 'plugins/house-style/scripts/__pycache__')))
  assert.ok(existsSync(join(folder, 'plugins/house-style/scripts/run.sh')))
})

test('build takes the last release\'s bundle folder, and refuses a flag it does not know or one with no value', () => {
  const source = makeSource()
  const folder = tempFolder('built')
  const last = tempFolder('last')
  writeFileSync(join(last, 'build.json'), JSON.stringify({ version: '0.9.0', plugins: {} }))
  const run = (...words) => agentSetup(makeDevice(), ['build', ...words], { tool: join(source, 'bin/agent-setup.js') })
  const out = join(folder, 'agent-setup.tgz')
  const built = run('1.0.0', '--out', out, '--last', last)
  assert.equal(built.code, 0, built.both)
  assert.ok(existsSync(out))
  const empty = run('1.0.0', '--out', join(folder, 'none.tgz'), '--last', tempFolder('empty'))
  assert.equal(empty.code, 1, empty.both)
  assert.match(empty.err, /is not an unpacked bundle/)
  const other = join(folder, 'no-version.tgz')
  assert.equal(run('--out', other).code, 0)
  assert.ok(existsSync(other))
  for (const words of [['--nope', 'x'], ['1.0.0', '--last'], ['--out', '--last', last], ['1.0.0', '2.0.0']]) {
    const refused = run(...words)
    assert.equal(refused.code, 1, words.join(' '))
    assert.match(refused.err, /usage: agent-setup build \[version\] \[--out file\] \[--last folder\]/)
  }
})

test('plugin news prints nothing where no plugin follows, and refuses a folder that holds no bundle', () => {
  const source = makeSource()
  const last = tempFolder('last')
  writeFileSync(join(last, 'build.json'), JSON.stringify({ version: '0.9.0', plugins: {} }))
  const run = (folder) => agentSetup(makeDevice(), ['plugin', 'news', folder], { tool: join(source, 'bin/agent-setup.js') })
  const quiet = run(last)
  assert.equal(quiet.code, 0, quiet.both)
  assert.equal(quiet.both, '')
  const empty = run(tempFolder('empty'))
  assert.equal(empty.code, 1, empty.both)
  assert.match(empty.err, /is not an unpacked bundle/)
})

test('a plugin script with its run bit set still has it on the device', async () => {
  const { device } = await installed()
  const script = join(device.home, '.claude/skills/house-style/scripts/run.sh')
  assert.ok(statSync(script).mode & 0o111)
  assert.ok(statSync(join(share(device), 'current/plugins/house-style/scripts/run.sh')).mode & 0o111)
})

test('update to a bundle with other rules updates the rules and leaves one version folder', async () => {
  const { device } = await installed()
  const next = await makeBundle(makeSource({ rules: 'rules v2\n' }), '1.1.0')
  const result = agentSetup(device, ['update'], { bundle: next })
  assert.equal(result.code, 0, result.both)
  assert.equal(claudeRules(device), 'rules v2\n')
  assert.equal(readdirSync(share(device)).filter((name) => name !== 'current').length, 1)
  assert.match(current(device), /^1\.1\.0-/)
  assert.match(agentSetup(device, []).out, /nothing to do/)
})

// I3: `claude mcp` keeps its servers in $CLAUDE_CONFIG_DIR/.claude.json, and refuses a name it already holds.
test('with CLAUDE_CONFIG_DIR set, a second and third run and an update exit 0', async () => {
  const mcp = { context7: { command: 'echo', args: ['hi'] } }
  const source = makeSource({ extraConfig: { mcp } })
  const claude = fakeClaude()
  const plain = makeDevice()
  const device = { ...plain, path: `${claude.bin}:${plain.path}` }
  const env = { CLAUDE_CONFIG_DIR: join(device.home, '.config/claude') }
  const first = fromCheckout(device, source, [], await makeBundle(source), env)
  assert.equal(first.code, 0, first.both)
  const servers = JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR, '.claude.json'), 'utf8')).mcpServers
  assert.deepEqual(servers, { context7: { type: 'stdio', ...mcp.context7, env: {} } })
  for (const run of ['second', 'third']) {
    const again = agentSetup(device, [], { env })
    assert.equal(again.code, 0, `${run} run: ${again.both}`)
  }
  const next = await makeBundle(makeSource({ rules: 'rules v2\n', extraConfig: { mcp } }), '1.1.0')
  const update = agentSetup(device, ['update'], { bundle: next, env })
  assert.equal(update.code, 0, update.both)
  assert.equal(claudeRules(device), 'rules v2\n')
  assert.deepEqual(claude.calls(), ['mcp add -s user context7 -- echo hi'])
})

// R39: a `run` change depends on an outside program, so when it fails it is named and left, and the rest goes on.
test('a server claude fails to add is named, the rest is set up, exit 1, and the next run adds it', async () => {
  const mcp = { context7: { command: 'echo', args: ['hi'] } }
  const source = makeSource({ extraConfig: { mcp } })
  const device = makeDevice()
  const first = fromCheckout(withClaude(device, fakeClaude({ fails: true })), source, [], await makeBundle(source))
  assert.equal(first.code, 1, first.both)
  assert.match(first.out, /cannot: ~\/\.claude\.json - add MCP server context7 for Claude Code: .*failing on purpose/)
  assert.equal(claudeRules(device), 'rules v1\n')
  assert.equal(stateOf(device).mcp['claude-code'], undefined)
  const claude = fakeClaude()
  const second = agentSetup(withClaude(device, claude), [])
  assert.equal(second.code, 0, second.both)
  assert.deepEqual(claude.calls(), ['mcp add -s user context7 -- echo hi'])
  assert.deepEqual(stateOf(device).mcp['claude-code'].servers, mcp)
})

test('remove names a server claude fails to remove, removes the rest, keeps its claim, and a later remove ends', async () => {
  const mcp = { context7: { command: 'echo', args: ['hi'] } }
  const source = makeSource({ extraConfig: { mcp } })
  const device = makeDevice()
  const claude = fakeClaude()
  assert.equal(fromCheckout(withClaude(device, claude), source, [], await makeBundle(source)).code, 0)
  const first = agentSetup(withClaude(device, fakeClaude({ fails: true })), ['remove'])
  assert.equal(first.code, 1, first.both)
  assert.match(first.out, /cannot: ~\/\.claude\.json - remove MCP server context7 for Claude Code/)
  assert.ok(!existsSync(join(device.home, '.claude/CLAUDE.md')))
  assert.deepEqual(stateOf(device).mcp['claude-code'].servers, mcp)
  const second = agentSetup(withClaude(device, claude), ['remove'])
  assert.equal(second.code, 0, second.both)
  assert.deepEqual(claude.calls(), ['mcp add -s user context7 -- echo hi', 'mcp remove -s user context7'])
})

test('update with a cut-off file exits 1 and keeps the old copy', async () => {
  const { device } = await installed()
  const next = await makeBundle(makeSource({ rules: 'rules v2\n' }), '1.1.0')
  truncateSync(next, Math.floor(statSync(next).size / 2))
  const before = current(device)
  const result = agentSetup(device, ['update'], { bundle: next })
  assert.equal(result.code, 1, result.both)
  assert.equal(current(device), before)
  assert.equal(claudeRules(device), 'rules v1\n')
  assert.equal(agentSetup(device, ['check']).code, 0)
})

test('a bundle with one plugin file changed exits 1 naming the plugin and writes nothing', async () => {
  const source = makeSource()
  const bundle = await makeBundle(source)
  const folder = unpack(bundle)
  writeFileSync(join(folder, 'plugins/house-style/SKILL.md'), 'changed after the build\n')
  const altered = join(tempFolder('altered'), 'agent-setup.tgz')
  execFileSync('tar', ['-czf', altered, '-C', dirname(folder), 'package'])
  const device = makeDevice()
  const before = snapshot(device.home)
  const result = fromCheckout(device, source, [], altered)
  assert.equal(result.code, 1)
  assert.match(result.both, /house-style/)
  assert.deepEqual(snapshot(device.home), before)
})

test('plugin check in a git checkout runs there and downloads no bundle', () => {
  const source = makeSource()
  const device = makeDevice({ npm: false })
  const before = snapshot(device.home)
  const ok = agentSetup(device, ['plugin', 'check'], { tool: join(source, 'bin/agent-setup.js') })
  assert.equal(ok.code, 0, ok.both)
  assert.deepEqual(snapshot(device.home), before)
  const broken = makeSource({ extraConfig: { plugins: { 'house-style': { accepted: { 'no-such-finding here': 'a reason' } } } } })
  const bad = agentSetup(device, ['plugin', 'check'], { tool: join(broken, 'bin/agent-setup.js') })
  assert.equal(bad.code, 1)
  assert.match(bad.both, /house-style/)
})

test('check on a changed device exits 1 and changes no file', async () => {
  const { device } = await installed()
  writeFileSync(join(device.home, '.claude/CLAUDE.md'), 'my own edit\n')
  rmSync(join(device.home, '.config/ghostty/config'))
  const before = snapshot(device.home)
  const result = agentSetup(device, ['check'])
  assert.equal(result.code, 1, result.both)
  assert.deepEqual(snapshot(device.home), before)
})

// R40: remove is the way back, so a path the owner took over must not keep it from finishing.
test('remove with a skill link replaced by the owner\'s folder ends on the second run and keeps the folder', async () => {
  const { device } = await installed()
  const skill = join(device.home, '.claude/skills/house-style')
  unlinkSync(skill)
  put(skill, { 'SKILL.md': 'mine\n' })
  const first = agentSetup(device, ['remove'])
  assert.equal(first.code, 1, first.both)
  assert.match(first.out, /cannot: ~\/\.claude\/skills\/house-style - no longer the link agent-setup made, so it stays/)
  const second = agentSetup(device, ['remove'])
  assert.equal(second.code, 0, second.both)
  assert.equal(readFileSync(join(skill, 'SKILL.md'), 'utf8'), 'mine\n')
  assert.ok(!existsSync(share(device)))
})

test('remove gives back HOME as it was, plus the backups', async () => {
  const source = makeSource()
  const bundle = await makeBundle(source)
  const device = makeDevice()
  put(device.home, { '.claude/CLAUDE.md': 'my old rules\n', '.claude/settings.json': '{\n  "theme": "dark"\n}\n' })
  const before = snapshot(device.home)
  assert.equal(fromCheckout(device, source, [], bundle).code, 0)
  assert.equal(agentSetup(device, []).code, 0)
  const result = agentSetup(device, ['remove'])
  assert.equal(result.code, 0, result.both)
  const backups = join(device.home, '.local/state/agent-setup/backups')
  assert.ok(readdirSync(backups).length >= 1)
  const after = snapshot(device.home)
  // Folders that earlier tasks created and leave behind (a deferred minor) are empty folders only.
  for (const key of Object.keys(after)) {
    if (key.startsWith('/.local/state/agent-setup/backups') || (!(key in before) && after[key] === 'dir')) delete after[key]
  }
  assert.deepEqual(after, before)
  assert.equal(readFileSync(join(device.home, '.claude/CLAUDE.md'), 'utf8'), 'my old rules\n')
  const saved = readdirSync(backups, { recursive: true }).filter((name) => name.endsWith('CLAUDE.md'))
  assert.equal(saved.length, 1)
})

test('a run with ~/.local/bin off PATH prints the line to add', async () => {
  const source = makeSource()
  const bundle = await makeBundle(source)
  const off = makeDevice()
  off.path = toolsOn(['node', 'tar', 'gzip', 'npm'])
  const result = fromCheckout(off, source, [], bundle)
  assert.equal(result.code, 0, result.both)
  assert.match(result.out, /export PATH="\$HOME\/\.local\/bin:\$PATH"/)
  const on = makeDevice()
  assert.doesNotMatch(fromCheckout(on, source, [], bundle).out, /export PATH/)
})

test('a failed apply puts the old copy back and removes the new one', async () => {
  const { device } = await installed()
  const next = await makeBundle(makeSource({ rules: 'rules v2\n' }), '1.1.0')
  const before = current(device)
  chmodSync(join(device.home, '.claude'), 0o555)
  try {
    const result = agentSetup(device, ['update'], { bundle: next })
    assert.equal(result.code, 1, result.both)
  } finally {
    chmodSync(join(device.home, '.claude'), 0o755)
  }
  assert.equal(current(device), before)
  assert.deepEqual(readdirSync(share(device)).sort(), [before, 'current'].sort())
  assert.equal(claudeRules(device), 'rules v1\n')
  assert.equal(agentSetup(device, ['check']).code, 0)
})

test('nothing is written when ~/.local/share is a link', async () => {
  const source = makeSource()
  const bundle = await makeBundle(source)
  const device = makeDevice()
  const elsewhere = tempFolder('elsewhere')
  mkdirSync(join(device.home, '.local'))
  symlinkSync(elsewhere, join(device.home, '.local/share'))
  const result = fromCheckout(device, source, [], bundle)
  assert.equal(result.code, 1)
  assert.match(result.both, /\.local\/share/)
  assert.deepEqual(readdirSync(elsewhere), [])
  assert.equal(existsSync(join(device.home, '.claude')), false)
})

test('a file that is not ours at ~/.local/bin/agent-setup stays, and the run exits 1', async () => {
  const source = makeSource()
  const bundle = await makeBundle(source)
  const device = makeDevice()
  put(device.home, { '.local/bin/agent-setup': 'someone else\n' })
  const result = fromCheckout(device, source, [], bundle)
  assert.equal(result.code, 1, result.both)
  assert.match(result.both, /\.local\/bin\/agent-setup/)
  assert.equal(readFileSync(join(device.home, '.local/bin/agent-setup'), 'utf8'), 'someone else\n')
  assert.equal(claudeRules(device), 'rules v1\n')
})

// Drives the command on a terminal (a pty): waits for the prompt, runs `whileWaiting`'s write, then sends Enter.
const PTY_DRIVER = `
import json, os, pty, select, sys
command, env, tamper = json.loads(sys.argv[1]), json.loads(sys.argv[2]), json.loads(sys.argv[3])
pid, fd = pty.fork()
if pid == 0:
    os.execve(command[0], command, env)
seen, sent = b'', False
while True:
    ready, _, _ = select.select([fd], [], [], 30)
    if not ready:
        break
    try:
        chunk = os.read(fd, 4096)
    except OSError:
        break
    if not chunk:
        break
    seen += chunk
    if b'Press Enter' in seen and not sent:
        if tamper:
            open(tamper['path'], 'w').write(tamper['text'])
        os.write(fd, b'\\r')
        sent = True
_, status = os.waitpid(pid, 0)
print(json.dumps({'code': os.waitstatus_to_exitcode(status), 'out': seen.decode(errors='replace'), 'prompted': sent}))
`

function onTerminal(device, args, { bundle, tamper } = {}) {
  const env = { HOME: device.home, PATH: device.path, TMPDIR: process.env.TMPDIR ?? '/tmp', ...(bundle && { AGENT_SETUP_BUNDLE: bundle }) }
  const command = [join(device.home, '.local/bin/agent-setup'), ...args]
  const ran = spawnSync('python3', ['-I', '-c', PTY_DRIVER, JSON.stringify(command), JSON.stringify(env), JSON.stringify(tamper ?? null)], { encoding: 'utf8' })
  assert.equal(ran.status, 0, ran.stderr)
  return JSON.parse(ran.stdout)
}

// An installed device whose own CLAUDE.md edit makes the next update ask, with a v2 bundle that also changes settings.
async function askingDevice() {
  const { device } = await installed()
  const next = await makeBundle(makeSource({ rules: 'rules v2\n', claudeModel: 'sonnet' }), '1.1.0')
  writeFileSync(join(device.home, '.claude/CLAUDE.md'), 'my own edit\n')
  return { device, next }
}

test('Enter on a terminal lets a run that asks go on', async () => {
  const { device, next } = await askingDevice()
  const result = onTerminal(device, ['update'], { bundle: next })
  assert.equal(result.prompted, true)
  assert.equal(result.code, 0, result.out)
  assert.equal(claudeRules(device), 'rules v2\n')
  assert.match(current(device), /^1\.1\.0-/)
})

test('a settings file saved while the run waits for Enter stops the run and loses nothing', async () => {
  const { device, next } = await askingDevice()
  const before = current(device)
  const settings = join(device.home, '.claude/settings.json')
  const saved = '{"model":"opus","theme":"saved while waiting"}\n'
  const result = onTerminal(device, ['update'], { bundle: next, tamper: { path: settings, text: saved } })
  assert.equal(result.code, 1, result.out)
  assert.match(result.out, /changed since the plan/)
  assert.equal(readFileSync(settings, 'utf8'), saved)
  assert.equal(claudeRules(device), 'my own edit\n')
  assert.equal(current(device), before)
  assert.equal(readdirSync(share(device)).filter((name) => name !== 'current').length, 1)
})

test('check downloads into a folder of its own and leaves nothing under ~/.npm', async () => {
  const source = makeSource()
  const bundle = await makeBundle(source)
  const device = makeDevice()
  const before = snapshot(device.home)
  const result = fromCheckout(device, source, ['check'], bundle)
  assert.equal(result.code, 1, result.both)
  assert.deepEqual(snapshot(device.home), before)
})

// An npm that serves one bundle per release URL and logs each call, so a test can see which URL was asked for.
function fakeNpm(device, served) {
  const log = join(tempFolder('npm log'), 'calls')
  const lines = Object.entries(served).map(([part, file]) => `  *${part}*) /bin/cp "${file}" ./agent-setup-served.tgz ;;`)
  writeFileSync(join(dirname(log), 'npm'), `#!/bin/sh\necho "$2" >> "${log}"\ncase "$2" in\n${lines.join('\n')}\n  *) exit 1 ;;\nesac\n`)
  chmodSync(join(dirname(log), 'npm'), 0o755)
  device.path = [dirname(log), toolsOn(['node', 'tar', 'gzip']), join(device.home, '.local/bin')].join(':')
  return log
}

test('a bare run on an installed copy with altered plugins puts back its own version, not the newest', async () => {
  const { device, bundle } = await installed()
  const newest = await makeBundle(makeSource({ rules: 'rules v2\n' }), '2.0.0')
  const log = fakeNpm(device, { '/releases/download/v1.0.0/': bundle, '/releases/latest/': newest })
  writeFileSync(join(share(device), 'current/plugins/house-style/SKILL.md'), 'altered on the device\n')
  const result = agentSetup(device, [])
  assert.equal(result.code, 0, result.both)
  assert.match(readFileSync(log, 'utf8'), /releases\/download\/v1\.0\.0\//)
  assert.doesNotMatch(readFileSync(log, 'utf8'), /latest/)
  assert.equal(claudeRules(device), 'rules v1\n')
  assert.match(readFileSync(join(share(device), 'current/plugins/house-style/SKILL.md'), 'utf8'), /^---/)
})

// Ledger 198: the release tag is v plus the version, and the owner may type either.
test('update v1.1.0 asks for the v1.1.0 release, not vv1.1.0', async () => {
  const { device } = await installed()
  const next = await makeBundle(makeSource({ rules: 'rules v2\n' }), '1.1.0')
  const log = fakeNpm(device, { '/releases/download/v1.1.0/': next })
  const result = agentSetup(device, ['update', 'v1.1.0'])
  assert.equal(result.code, 0, result.both)
  assert.doesNotMatch(readFileSync(log, 'utf8'), /vv/)
  assert.equal(claudeRules(device), 'rules v2\n')
})

test('check on an installed copy with altered plugins names them and downloads nothing', async () => {
  const { device } = await installed()
  const log = fakeNpm(device, {})
  writeFileSync(join(share(device), 'current/plugins/house-style/SKILL.md'), 'altered on the device\n')
  const result = agentSetup(device, ['check'])
  assert.equal(result.code, 1)
  assert.match(result.both, /house-style/)
  assert.equal(existsSync(log), false)
})

test('a hand-made current link to .. loses nothing when the run switches it', async () => {
  const { device } = await installed()
  const old = current(device)
  writeFileSync(join(share(device), '../keep'), 'mine\n')
  unlinkSync(join(share(device), 'current'))
  symlinkSync('..', join(share(device), 'current'))
  const next = await makeBundle(makeSource({ rules: 'rules v2\n' }), '1.1.0')
  const result = agentSetup(device, ['update'], { bundle: next, tool: join(share(device), old, 'bin/agent-setup.js') })
  assert.equal(result.code, 0, result.both)
  assert.equal(readFileSync(join(share(device), '../keep'), 'utf8'), 'mine\n')
  assert.ok(existsSync(join(share(device), old)))
  assert.match(current(device), /^1\.1\.0-/)
})

test('a failed apply puts back a current link that pointed at an absolute path', async () => {
  const { device } = await installed()
  const old = join(share(device), current(device))
  unlinkSync(join(share(device), 'current'))
  symlinkSync(old, join(share(device), 'current'))
  const next = await makeBundle(makeSource({ rules: 'rules v2\n' }), '1.1.0')
  chmodSync(join(device.home, '.claude'), 0o555)
  try {
    assert.equal(agentSetup(device, ['update'], { bundle: next, tool: join(old, 'bin/agent-setup.js') }).code, 1)
  } finally {
    chmodSync(join(device.home, '.claude'), 0o755)
  }
  assert.equal(current(device), old)
})

// ---- a plugin installed whole

const COMMIT = 'c'.repeat(40)
const FLOW_HOOKS = { hooks: { Stop: [{ hooks: [{ type: 'command', command: '~/.local/bin/tool hook stop || true' }] }] } }

// An outside plugin `flow` as GitHub would serve it at COMMIT, and the config entry that pins it.
async function wholePlugin(says, tag = 'v1') {
  const work = tempFolder('repo')
  const top = join(work, `flow-${COMMIT}`)
  put(top, {
    '.claude-plugin/plugin.json': JSON.stringify({ name: 'flow', version: '1.0.0' }),
    '.claude-plugin/marketplace.json': JSON.stringify({ name: 'flow-market', plugins: [{ name: 'flow', source: './' }] }),
    'bin/tool': `#!/bin/sh\necho "${says}"\n`,
    'hooks/codex.json': JSON.stringify(FLOW_HOOKS),
    'skills/a/SKILL.md': '---\nname: a\n---\nText\n',
  })
  chmodSync(join(top, 'bin/tool'), 0o755)
  execFileSync('tar', ['-czf', join(work, 'repo.tgz'), '-C', work, `flow-${COMMIT}`])
  const download = async () => readFileSync(join(work, 'repo.tgz'))
  const fetched = join(tempFolder('fetched'), 'flow')
  await fetchPlugin({ source: 'github:o/flow', commit: COMMIT, into: fetched, download, whole: true })
  const entry = { source: 'github:o/flow', tag, install: 'plugin', commit: COMMIT, checksum: treeChecksum(fetched) }
  return { download, plugins: { 'house-style': {}, flow: entry } }
}

async function wholeBundle(says, version, tag) {
  const { download, plugins } = await wholePlugin(says, tag)
  return makeBundle(makeSource({ extraConfig: { plugins } }), version, download)
}

const withAgents = (device, agents) => ({ ...device, path: `${device.path}:${agents.bin}` })
const runTool = (device) => execFileSync(join(device.home, '.local/bin/tool'), { encoding: 'utf8' }).trim()
const codexHooks = (device) => JSON.parse(readFileSync(join(device.home, '.codex/hooks.json'), 'utf8'))

test('a whole plugin: agents register it, its command runs, an update registers Codex again, remove takes it all back', async () => {
  const agents = fakeAgents()
  const device = withAgents(makeDevice({ npm: false }), agents)
  const before = snapshot(device.home)
  const folder = join(share(device), 'current/plugins/flow')
  const first = agentSetup(device, [], { tool: join(unpack(await wholeBundle('tool v1', '1.0.0')), 'bin/agent-setup.js') })
  assert.equal(first.code, 0, first.both)
  assert.deepEqual(agents.calls(), [
    `claude plugin marketplace add ${folder}`, 'claude plugin install flow@flow-market',
    'codex plugin marketplace remove flow-market', `codex plugin marketplace add ${folder}`, 'codex plugin add flow@flow-market',
    `pi install ${folder}`, `agy plugin install ${folder}`,
  ])
  assert.doesNotMatch(first.both, /skipped/, 'clearing a name that is not there is not shown')
  assert.equal(runTool(device), 'tool v1')
  assert.deepEqual(codexHooks(device), FLOW_HOOKS)
  assert.ok(!existsSync(join(device.home, '.claude/skills/a')), 'the agent\'s plugin system lists a whole plugin\'s skills')
  assert.match(stateOf(device).plugins.flow.agents.codex, new RegExp(`^sha256-tree:[0-9a-f]{64} in ${current(device)}$`))
  agents.forget()
  for (const words of [[], ['check']]) {
    const again = agentSetup(device, words)
    assert.equal(again.code, 0, again.both)
    assert.match(again.out, /nothing to do/)
  }
  assert.deepEqual(agents.calls(), [])
  const update = agentSetup(device, ['update'], { tool: join(unpack(await wholeBundle('tool v2', '1.1.0')), 'bin/agent-setup.js'), fetched: true })
  assert.equal(update.code, 0, update.both)
  assert.deepEqual(agents.calls(), [
    'codex plugin marketplace remove flow-market', `codex plugin marketplace add ${folder}`, 'codex plugin add flow@flow-market',
    `agy plugin install ${folder}`,
  ])
  assert.equal(runTool(device), 'tool v2')
  assert.match(stateOf(device).plugins.flow.agents.codex, new RegExp(` in ${current(device)}$`))
  agents.forget()
  const removed = agentSetup(device, ['remove'])
  assert.equal(removed.code, 0, removed.both)
  assert.equal(agents.calls().length, 6)
  const after = snapshot(device.home)
  for (const key of Object.keys(after)) {
    if (key.startsWith('/.local/state/agent-setup/backups') || (!(key in before) && after[key] === 'dir')) delete after[key]
  }
  assert.deepEqual(after, before)
})

test('--files-only sets up files and links and runs no agent\'s command, on a first run, a check and an update', async () => {
  const agents = fakeAgents()
  const device = withAgents(makeDevice({ npm: false }), agents)
  const tool = join(unpack(await wholeBundle('tool v1', '1.0.0')), 'bin/agent-setup.js')
  const first = agentSetup(device, ['--files-only'], { tool })
  assert.equal(first.code, 0, first.both)
  assert.equal(runTool(device), 'tool v1')
  assert.deepEqual(codexHooks(device), FLOW_HOOKS)
  assert.equal(claudeRules(device), 'rules v1\n')
  const check = agentSetup(device, ['check', '--files-only'])
  assert.equal(check.code, 0, check.both)
  assert.match(check.out, /nothing to do/)
  const update = agentSetup(device, ['update', '--files-only'], { tool: join(unpack(await wholeBundle('tool v2', '1.1.0')), 'bin/agent-setup.js'), fetched: true })
  assert.equal(update.code, 0, update.both)
  assert.equal(runTool(device), 'tool v2')
  assert.deepEqual(agents.calls(), [])
  assert.equal(stateOf(device).plugins, undefined)
  const plain = agentSetup(device, ['check'])
  assert.equal(plain.code, 1, plain.both)
  assert.match(plain.out, /run {3}.*claude plugin install flow@flow-market/)
  for (const words of [['remove', '--files-only'], ['plugin', 'check', '--files-only']]) {
    const refused = agentSetup(device, words)
    assert.equal(refused.code, 1)
    assert.match(refused.err, /usage: /)
  }
})

test('a plugin command an agent refuses: exit 1, the rest is set up, and the next run registers it', async () => {
  const agents = fakeAgents()
  agents.failOn('claude', 'plugin install')
  const device = withAgents(makeDevice({ npm: false }), agents)
  const first = agentSetup(device, [], { tool: join(unpack(await wholeBundle('tool v1', '1.0.0')), 'bin/agent-setup.js') })
  assert.equal(first.code, 1, first.both)
  assert.match(first.out, /cannot: .*register plugin flow in Claude Code: .*failing on purpose/)
  assert.equal(runTool(device), 'tool v1')
  assert.ok(!('claude-code' in stateOf(device).plugins.flow.agents))
  agents.heal('claude')
  agents.forget()
  const second = agentSetup(device, [])
  assert.equal(second.code, 0, second.both)
  assert.deepEqual(agents.calls().map((line) => line.split(' ').slice(0, 3).join(' ')), ['claude plugin marketplace', 'claude plugin install'])
})

test('with an agent missing, a run names it and check exits 0', async () => {
  const agents = fakeAgents(['claude', 'codex', 'agy'])
  const device = withAgents(makeDevice({ npm: false }), agents)
  const first = agentSetup(device, [], { tool: join(unpack(await wholeBundle('tool v1', '1.0.0')), 'bin/agent-setup.js') })
  assert.equal(first.code, 0, first.both)
  assert.match(first.both, /Pi: no pi on PATH, so these plugins are not registered or checked in it: flow\./)
  const check = agentSetup(device, ['check'])
  assert.equal(check.code, 0, check.both)
})

// ---- what update says about versions

const VERSION_LINE = /^plugin flow: .* → /m

test('update names a plugin\'s version change, back to an older one too; a first run, a plain run and a check do not', async () => {
  const device = withAgents(makeDevice(), fakeAgents())
  const old = unpack(await wholeBundle('tool v1', '1.0.0', 'flow--v1.0.0'))
  const first = agentSetup(device, [], { tool: join(old, 'bin/agent-setup.js') })
  assert.equal(first.code, 0, first.both)
  assert.doesNotMatch(first.both, VERSION_LINE)
  const update = agentSetup(device, ['update'], { bundle: await wholeBundle('tool v2', '1.1.0', 'flow--v1.1.0') })
  assert.equal(update.code, 0, update.both)
  assert.ok(update.out.split('\n').includes('plugin flow: 1.0.0 → 1.1.0'), update.both)
  const plain = agentSetup(device, [])
  assert.equal(plain.code, 0, plain.both)
  assert.doesNotMatch(plain.both, VERSION_LINE)
  const check = agentSetup(device, ['check'], { tool: join(old, 'bin/agent-setup.js') })
  assert.equal(check.code, 1, check.both)
  assert.doesNotMatch(check.both, VERSION_LINE)
  const file = join(old, 'build.json')
  const { followed, ...built } = JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(file, JSON.stringify(built))
  const back = agentSetup(device, ['update'], { tool: join(old, 'bin/agent-setup.js'), fetched: true })
  assert.equal(back.code, 0, back.both)
  assert.ok(back.out.split('\n').includes('plugin flow: 1.1.0 → 1.0.0'), back.both)
  assert.equal(runTool(device), 'tool v1')
})

test('only an update with no version asked names a held back release, and it still exits 0', async () => {
  const { download, plugins } = await wholePlugin('tool v1', 'flow--v1.1.0')
  plugins.flow.follow = 'latest'
  const flagged = await wholePlugin('git commit --no-verify')
  const release = { tag: 'flow--v1.2.0', commit: 'd'.repeat(40) }
  const served = (asked) => (asked.commit === release.commit ? flagged : { download }).download(asked)
  const printed = []
  const bundle = await makeBundle(
    makeSource({ extraConfig: { plugins } }), '1.1.0', served, async () => [release], (line) => printed.push(line))
  assert.match(printed.join('\n'), /flow 1\.2\.0 is held back: no reason yet for /)
  const device = withAgents(makeDevice(), fakeAgents())
  const before = unpack(await wholeBundle('tool v1', '1.0.0', 'flow--v1.1.0'))
  assert.equal(agentSetup(device, [], { tool: join(before, 'bin/agent-setup.js') }).code, 0)
  const held = 'plugin flow: 1.2.0 is held back until you approve it. In the agent-setup repo: node bin/agent-setup.js plugin approve flow'
  const update = agentSetup(device, ['update'], { bundle })
  assert.equal(update.code, 0, update.both)
  assert.ok(update.out.split('\n').includes(held), update.both)
  assert.doesNotMatch(update.both, VERSION_LINE)
  for (const words of [[], ['check'], ['update', 'v1.1.0']]) {
    const quiet = agentSetup(device, words, { bundle })
    assert.equal(quiet.code, 0, quiet.both)
    assert.doesNotMatch(quiet.both, /held back/, words.join(' '))
  }
})
