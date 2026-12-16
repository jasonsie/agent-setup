import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync,
  symlinkSync, truncateSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from '../src/bundle.js'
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

async function makeBundle(source, version = '1.0.0') {
  const out = join(tempFolder('bundle'), 'agent-setup.tgz')
  await build({ root: source, version, out })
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
