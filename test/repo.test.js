import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadDefault, follows, ConfigError } from '../src/config.js'
import { APPS } from '../src/apps.js'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

// Builds a small default folder; `edit` may change the parts before they are written.
function makeDefault(edit = () => {}) {
  const parts = {
    config: {
      settings: { codex: { approval_policy: 'on-request' } },
      mcp: {},
      plugins: { 'house-style': {}, tutor: { needs: ['house-style'] } },
    },
    dotfiles: { ghostty: '~/.config/ghostty' },
    dotfileFolders: { ghostty: { config: 'font-size = 14\n' } },
    pluginFolders: { 'house-style': 'house-style', tutor: 'tutor' },
    rules: 'load the `house-style` skill\n',
  }
  edit(parts)
  const root = mkdtempSync(join(tmpdir(), 'agent-setup-'))
  mkdirSync(join(root, 'config'))
  writeFileSync(join(root, 'config/config.json'), JSON.stringify(parts.config))
  writeFileSync(join(root, 'config/dotfiles.json'), JSON.stringify(parts.dotfiles))
  writeFileSync(join(root, 'config/rules.md'), parts.rules)
  for (const [name, files] of Object.entries(parts.dotfileFolders)) {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, 'dotfiles', name, file)), { recursive: true })
      writeFileSync(join(root, 'dotfiles', name, file), text)
    }
  }
  for (const [folder, skillName] of Object.entries(parts.pluginFolders)) {
    mkdirSync(join(root, 'plugins', folder), { recursive: true })
    writeFileSync(join(root, 'plugins', folder, 'SKILL.md'), `---\nname: ${skillName}\n---\n`)
  }
  return root
}

function loadError(edit) {
  const root = makeDefault(edit)
  try {
    let caught
    try {
      loadDefault(root)
    } catch (error) {
      caught = error
    }
    assert.ok(caught instanceof ConfigError, `expected ConfigError, got ${caught}`)
    return caught
  } finally {
    rmSync(root, { recursive: true })
  }
}

test('the real default loads', () => {
  const d = loadDefault(repoRoot)
  assert.deepEqual(Object.keys(d.settings).sort(), ['antigravity', 'claude-code', 'codex', 'pi'])
  assert.equal(d.settings.codex.approval_policy, 'on-request')
  assert.equal(d.settings.codex.sandbox_mode, 'workspace-write')
  assert.equal(d.settings['claude-code'].model, 'opus')
  assert.deepEqual(d.mcp.context7, { command: 'npx', args: ['-y', '@upstash/context7-mcp'] })
  assert.ok(!d.plugins['obra-superpowers'].agents.includes('claude-code'))
  assert.deepEqual(d.plugins.tutor.needs, ['house-style'])
  assert.deepEqual(d.plugins['house-style'].agents, ['claude-code', 'codex', 'pi', 'antigravity'])
  assert.deepEqual(d.plugins['house-style'].accepted, {})
  assert.ok(Buffer.isBuffer(d.rules))
  assert.deepEqual(d.dotfiles.ghostty.to, '.config/ghostty')
  assert.deepEqual(d.dotfiles.herdr.to, '.config/herdr')
  const [config] = d.dotfiles.ghostty.files
  assert.equal(config.path, 'config')
  assert.ok(Buffer.isBuffer(config.data))
  assert.equal(typeof config.mode, 'number')
})

test('a small default loads with defaults filled in', () => {
  const root = makeDefault()
  try {
    const d = loadDefault(root)
    assert.equal(d.rules.toString(), 'load the `house-style` skill\n')
    assert.equal(d.dotfiles.ghostty.files[0].data.toString(), 'font-size = 14\n')
    assert.equal(d.plugins.tutor.accepted && Object.keys(d.plugins.tutor.accepted).length, 0)
  } finally {
    rmSync(root, { recursive: true })
  }
})

test('an unknown agent names it', () => {
  const error = loadError(p => { p.config.settings.cursor = {} })
  assert.match(error.message, /cursor/)
  assert.doesNotMatch(error.message, /\n/)
})

test('an unknown top-level field names it', () => {
  assert.match(loadError(p => { p.config.hooks = {} }).message, /hooks/)
})

test('an unknown plugin field names it', () => {
  assert.match(loadError(p => { p.config.plugins.tutor.colour = 1 }).message, /colour/)
})

test('an unknown agent in a plugin names it', () => {
  assert.match(loadError(p => { p.config.plugins.tutor.agents = ['codex', 'pi', 'vim'] }).message, /vim/)
})

test('an unknown MCP field names it', () => {
  assert.match(loadError(p => { p.config.mcp.x = { command: 'npx', env: {} } }).message, /env/)
})

test('an MCP server without a command is refused', () => {
  assert.match(loadError(p => { p.config.mcp.x = { args: [] } }).message, /command/)
})

// Review m6: a tag or commit with no source names nothing to fetch, and an own plugin would quietly ignore it.
test('a tag or a commit without a source is refused, even on an own plugin', () => {
  assert.match(loadError(p => { p.config.plugins.tutor.tag = 'v1' }).message, /tutor.*no source/)
  assert.match(loadError(p => { p.config.plugins.tutor.commit = 'a'.repeat(40) }).message, /tutor.*no source/)
})

test('a source without a tag is refused', () => {
  assert.match(loadError(p => { p.config.plugins.outside = { source: 'github:a/b' } }).message, /outside.*tag/)
})

test('install takes only "plugin", and needs a source', () => {
  assert.match(loadError(p => { p.config.plugins.tutor.install = 'plugin' }).message, /tutor.*whole.*no source/)
  const outside = install => p => { p.config.plugins.outside = { source: 'github:a/b', tag: 'v1', install } }
  assert.match(loadError(outside('skills')).message, /outside.*install.*"skills".*"plugin"/)
  assert.match(loadError(outside(true)).message, /outside.*install/)
  const root = makeDefault(outside('plugin'))
  try {
    const { plugins } = loadDefault(root)
    assert.equal(plugins.outside.install, 'plugin')
    assert.equal('install' in plugins.tutor, false)
  } finally {
    rmSync(root, { recursive: true })
  }
})

test('follow takes only "latest", and needs a source and a release tag', () => {
  const outside = (tag, follow) => p => { p.config.plugins.outside = { source: 'github:a/b', tag, follow } }
  assert.match(loadError(outside('v1', 'newest')).message, /follow.*only value is "latest"/)
  assert.match(loadError(p => { p.config.plugins.tutor.follow = 'latest' }).message, /tutor.*follow.*no source/)
  assert.match(loadError(outside('v1', 'latest')).message, /outside--v1\.2\.3/)
  assert.match(loadError(outside(1, 'latest')).message, /outside.*tag must be a string/)
  const root = makeDefault(outside('outside--v1.0.0', 'latest'))
  try {
    const { plugins } = loadDefault(root)
    assert.equal(plugins.outside.follow, 'latest')
    assert.equal(follows(plugins.outside), true)
    assert.equal(follows(plugins.tutor), false)
  } finally {
    rmSync(root, { recursive: true })
  }
})

test('tutor without house-style is refused', () => {
  const error = loadError(p => {
    delete p.config.plugins['house-style']
    delete p.pluginFolders['house-style']
  })
  assert.match(error.message, /tutor.*house-style/)
})

test('codex without pi is refused, and pi without codex', () => {
  assert.match(loadError(p => { p.config.plugins.tutor.agents = ['codex'] }).message, /Codex and Pi share a skills folder/)
  assert.match(loadError(p => { p.config.plugins.tutor.agents = ['pi', 'claude-code'] }).message, /Codex and Pi share a skills folder/)
})

test('a dotfiles folder with no line is refused', () => {
  const error = loadError(p => { p.dotfileFolders.nvim = { init: 'x' } })
  assert.match(error.message, /nvim/)
})

test('a dotfiles line with no folder is refused', () => {
  const error = loadError(p => { p.dotfiles.nvim = '~/.config/nvim' })
  assert.match(error.message, /nvim/)
})

test('a dotfiles target outside the home folder is refused', () => {
  const error = loadError(p => { p.dotfiles.ghostty = '/etc/ghostty' })
  assert.match(error.message, /ghostty/)
})

test('one of your plugins without its folder is refused', () => {
  const error = loadError(p => { delete p.pluginFolders.tutor })
  assert.match(error.message, /tutor/)
})

test('each skill that rules.md names is a skill in the default', () => {
  const d = loadDefault(repoRoot)
  const named = [...d.rules.toString().matchAll(/`([a-z0-9-]+)` skill/g)].map(m => m[1])
  assert.ok(named.length > 0)
  for (const name of named) assert.ok(name in d.plugins, `${name} is not a plugin`)
})

test('each skill file that rules.md points at is one the default links there', () => {
  const d = loadDefault(repoRoot)
  const pointers = [...d.rules.toString().matchAll(/~\/(\S+)\/([a-z0-9-]+)\/SKILL\.md/g)]
  assert.ok(pointers.length > 0, 'rules.md points at no skill file')
  for (const [path, folder, name] of pointers) {
    assert.ok(d.plugins[name]?.agents.some(id => APPS[id].skills === folder), `${path} is not linked`)
  }
})

test('each of your plugins has a SKILL.md named like its folder', () => {
  const d = loadDefault(repoRoot)
  const own = Object.entries(d.plugins).filter(([, plugin]) => !plugin.source).map(([name]) => name)
  assert.deepEqual(own.sort(), ['affaan-m-onboard', 'herdr', 'house-style', 'learn', 'portable-plugin', 'tutor', 'which-skill'])
  for (const name of own) {
    const text = readFileSync(join(repoRoot, 'plugins', name, 'SKILL.md'), 'utf8')
    assert.match(text, new RegExp(`^---\\n(?:.*\\n)*?name: ${name}\\n`), name)
  }
})

// The forks carry other people's text, so they never ship unread.
test('only your own plugins follow their releases', () => {
  const d = loadDefault(repoRoot)
  const following = Object.entries(d.plugins).filter(([, plugin]) => follows(plugin))
  assert.ok(following.length > 0)
  for (const [name, plugin] of following) assert.match(plugin.source, /^github:jasonsie\//, name)
})

test('the app table names the four agents', () => {
  assert.deepEqual(Object.keys(APPS).sort(), ['antigravity', 'claude-code', 'codex', 'pi'])
  assert.equal(APPS['claude-code'].mcp.viaCommand, true)
  for (const [id, app] of Object.entries(APPS)) {
    if (id !== 'claude-code') assert.ok(!app.mcp.viaCommand, id)
    for (const path of [app.skills, app.rules, app.settings.path, app.mcp.path]) {
      assert.ok(!path.startsWith('/') && !path.startsWith('~'), `${id}: ${path}`)
    }
  }
  assert.deepEqual(APPS.codex.rulesOverride, { path: '.codex/AGENTS.override.md' })
  assert.deepEqual(APPS.pi.rulesOverride, { path: '.pi/agent/AGENTS.override.md', emptyHides: true })
  assert.equal(APPS['claude-code'].rulesOverride, undefined)
  assert.equal(APPS.antigravity.rulesOverride, undefined)
  assert.deepEqual(APPS.codex.folder, { variable: 'CODEX_HOME', path: '.codex' })
  assert.equal(APPS.codex.skills, APPS.pi.skills)
})

// The patterns are built from parts so this file does not match them itself.
const nameChar = '[A-Za-z0-9._-]'
const leaks = {
  'a home path': new RegExp('/Users/' + nameChar),
  'a homebrew path': new RegExp('/opt/homebrew/' + '[A-Za-z0-9._-]'),
  'an Anthropic key': new RegExp('sk-ant-' + '[A-Za-z0-9_-]{20,}'),
  'a GitHub token': new RegExp('gh' + 'p_[A-Za-z0-9]{36}'),
  'a GitHub fine-grained token': new RegExp('github' + '_pat_[A-Za-z0-9_]{22,}'),
  'an AWS key id': new RegExp('AK' + 'IA[0-9A-Z]{16}'),
  'a Slack token': new RegExp('xox[abposr]' + '-[A-Za-z0-9-]{10,}'),
  'a private key block': new RegExp('-----BEGIN [A-Z ]*PRIVATE' + ' KEY-----'),
}

test('no tracked file outside vendor/ holds a path or a secret', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8' })
    .split('\0').filter(file => file && !file.startsWith('vendor/'))
  assert.ok(tracked.length > 0)
  const hits = []
  for (const file of tracked) {
    const text = readFileSync(join(repoRoot, file), 'latin1')
    for (const [what, pattern] of Object.entries(leaks)) {
      if (pattern.test(text)) hits.push(`${file}: ${what}`)
    }
  }
  assert.deepEqual(hits, [])
})

test('the scan patterns match real values and not mentions', () => {
  assert.ok(leaks['a home path'].test('/Users' + '/someone/x'))
  assert.ok(!leaks['a home path'].test('/Users/<name>'))
  assert.ok(leaks['a homebrew path'].test('/opt/homebrew' + '/bin/node'))
  assert.ok(!leaks['a homebrew path'].test('/opt/homebrew paths'))
  assert.ok(leaks['an Anthropic key'].test('sk-ant-' + 'a'.repeat(24)))
  assert.ok(!leaks['an Anthropic key'].test('sk-ant-'))
  assert.ok(leaks['a GitHub token'].test('ghp_' + 'a'.repeat(36)))
  assert.ok(leaks['an AWS key id'].test('AKIA' + 'A'.repeat(16)))
  assert.ok(leaks['a Slack token'].test('xoxb-' + '1'.repeat(12)))
  assert.ok(leaks['a private key block'].test('-----BEGIN RSA PRIVATE ' + 'KEY-----'))
})

test('cloud setup script names no home folder, ends with exit 0 and parses', () => {
  const file = join(repoRoot, 'cloud/environment.sh')
  const text = readFileSync(file, 'utf8')
  assert.doesNotMatch(text, /\/Users\/|\/home\//)
  assert.doesNotMatch(text, /^\s*set\s+-\S*e/m)
  assert.equal(text.trimEnd().split('\n').pop(), 'exit 0')
  execFileSync('bash', ['-n', file])
})

test('cloud setup script clones only at scanned commits and loads every plugin from the bundle', () => {
  const text = readFileSync(join(repoRoot, 'cloud/environment.sh'), 'utf8')
  assert.match(text, /\?\.commit\?\?/)
  assert.doesNotMatch(text, /\.tag\b/)
  assert.doesNotMatch(text, /\/opt\/ai-plugins/)
  assert.match(text, /-n "\$zkfy_commit" \] && \[ -n "\$web_clipper_commit"/)
  const loop = text.split('\n').find((line) => line.startsWith('for plugin in '))
  for (const plugin of ['web-clipper', 'zkfy', 'agent-flow', 'web-teardown', 'daily-log']) assert.match(loop, new RegExp(`\\b${plugin}\\b`))
})

test('the cloud script skips zkfy\'s setup when a commit is not pinned, and ends with the report', () => {
  const home = mkdtempSync(join(tmpdir(), 'cloud-'))
  const bundle = join(home, '.local/share/agent-setup/current')
  mkdirSync(join(bundle, 'config'), { recursive: true })
  mkdirSync(join(bundle, 'plugins/zkfy/cloud'), { recursive: true })
  writeFileSync(join(bundle, 'plugins/zkfy/cloud/setup.sh'), '#!/bin/sh\necho "$ZKFY_REF $WEB_CLIPPER_REF" > "$HOME/setup-ran"\n')
  writeFileSync(join(bundle, 'config/config.json'), JSON.stringify({ plugins: { zkfy: { commit: 'aaa' } } }))
  const fakeBin = join(home, 'bin')
  mkdirSync(fakeBin)
  writeFileSync(join(fakeBin, 'npx'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const script = readFileSync(join(repoRoot, 'cloud/environment.sh'), 'utf8').replaceAll('/opt/', `${home}/`)
  const run = () => execFileSync('bash', ['-c', script], { env: { ...process.env, HOME: home, PATH: `${fakeBin}:${process.env.PATH}` } })
  run()
  assert.equal(existsSync(join(home, 'setup-ran')), false)
  writeFileSync(join(bundle, 'config/config.json'), JSON.stringify({ plugins: { zkfy: { commit: 'aaa' }, 'web-clipper': { commit: 'bbb' } } }))
  run()
  assert.equal(readFileSync(join(home, 'setup-ran'), 'utf8').trim(), 'aaa bbb')
  assert.match(readFileSync(join(home, 'agent-setup-report.txt'), 'utf8'), /^CLAUDE_CODE_PLUGIN_DIRS=.*\/plugins\/web-clipper:.*\/plugins\/zkfy:.*\/plugins\/daily-log$/m)
})

test('the five whole plugins are git-ignored, and so is every fetched plugin in config', () => {
  const ignored = readFileSync(join(repoRoot, '.gitignore'), 'utf8').split('\n')
  for (const name of ['agent-flow', 'daily-log', 'web-clipper', 'web-teardown', 'zkfy']) assert.ok(ignored.includes(`/plugins/${name}/`), `${name} is not in .gitignore`)
  const config = JSON.parse(readFileSync(join(repoRoot, 'config/config.json'), 'utf8'))
  for (const [name, plugin] of Object.entries(config.plugins)) {
    if (plugin.source) assert.ok(ignored.includes(`/plugins/${name}/`), `${name} is not in .gitignore`)
  }
})
