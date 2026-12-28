import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync,
  writeFileSync,
} from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { ConfigError, follows, isWhole, loadDefault } from './config.js'
import { isLitter, treeChecksum } from './files.js'
import { newestFirst } from './releases.js'
import { escapeControls, scan } from './scan.js'

const SOURCE = /^github:([A-Za-z0-9][A-Za-z0-9._-]*)\/([A-Za-z0-9][A-Za-z0-9._-]*)$/
const COMMIT = /^[0-9a-f]{40}$/
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const LICENCE_FILE = /^(?:LICENSE|LICENCE|COPYING|NOTICE|THIRD_PARTY|THIRD-PARTY)/i

const lstatOrNull = path => {
  try {
    return lstatSync(path)
  } catch {
    return null
  }
}
const isRealFolder = path => lstatOrNull(path)?.isDirectory() ?? false
const isRealFile = path => lstatOrNull(path)?.isFile() ?? false

function parseSource(source) {
  const match = SOURCE.exec(source ?? '')
  if (!match) throw new Error(`source "${source}" is not github:<owner>/<repo>`)
  return { owner: match[1], repo: match[2] }
}

export async function downloadCommit({ source, commit }) {
  const { owner, repo } = parseSource(source)
  const response = await fetch(`https://codeload.github.com/${owner}/${repo}/tar.gz/${commit}`)
  if (!response.ok) throw new Error(`download of ${source} at ${commit} failed: HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

function extractTarball(bytes, into) {
  const file = join(into, '..', `${into.split(sep).pop()}.tgz`)
  writeFileSync(file, bytes)
  try {
    execFileSync('tar', ['-xzf', file, '-C', into, '--strip-components=1'], { stdio: 'pipe' })
  } finally {
    rmSync(file, { force: true })
  }
}

function frontmatterName(text) {
  const head = text.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---/)?.[1] ?? ''
  const value = head.split('\n').find(line => line.startsWith('name:'))?.slice(5).trim() ?? ''
  return value.replace(/^(["'])(.*)\1$/, '$2')
}

function readManifest(item) {
  const path = join(item, '.claude-plugin/plugin.json')
  try {
    const manifest = isRealFile(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
    return typeof manifest === 'object' && manifest !== null && !Array.isArray(manifest) ? manifest : {}
  } catch {
    return {}
  }
}

function throughLink(root, path) {
  const parts = relative(root, path).split(sep)
  return parts.some((_, depth) => lstatOrNull(join(root, ...parts.slice(0, depth + 1)))?.isSymbolicLink())
}

function listedFolders(item) {
  const { skills = [] } = readManifest(item)
  return (Array.isArray(skills) ? skills : [skills]).map(path => {
    if (typeof path !== 'string') throw new Error(`its manifest's skills holds ${JSON.stringify(path)}, which is not a path`)
    if (path !== '.' && !path.startsWith('./')) throw new Error(`its skills path ${path} does not start with "./"`)
    if (path.split('/').includes('..')) throw new Error(`its skills path ${path} leaves the plugin`)
    const folder = join(item, path)
    if (!isRealFolder(folder) || throughLink(item, folder)) throw new Error(`its skills path ${path} is not a folder in the plugin`)
    return folder
  })
}

// The skill folders right inside `folder`. A skill folder or SKILL.md that is a link is refused, as copyKept refuses
// any link, not dropped without a word.
function skillsIn(root, folder) {
  const skills = []
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    const skill = join(folder, entry.name)
    const file = join(skill, 'SKILL.md')
    if (!existsSync(file)) continue
    if (entry.isSymbolicLink()) throw new Error(`${relative(root, skill)} is a link`)
    if (lstatOrNull(file)?.isSymbolicLink()) throw new Error(`${relative(root, file)} is a link`)
    if (isRealFile(file) && !throughLink(root, file)) skills.push(skill)
  }
  return skills.sort()
}

// A skill is named by its folder; one at the plugin's root, whose folder is a temporary copy, by its frontmatter
// `name`, else by the plugin's.
function skillName(item, folder) {
  if (folder !== item) return folder.split(sep).pop()
  const name = frontmatterName(readFileSync(join(folder, 'SKILL.md'), 'utf8')) || readManifest(item).name
  if (typeof name !== 'string' || !SKILL_NAME.test(name)) throw new Error('the skill at its root has no name')
  return name
}

// The default `skills/` folder and what the manifest's `skills` adds to it, each listed path a skill folder or a
// folder of them.
export function skillFolders(item) {
  const folders = []
  const base = join(item, 'skills')
  if (isRealFolder(base)) folders.push(...skillsIn(item, base))
  for (const listed of listedFolders(item)) {
    if (lstatOrNull(join(listed, 'SKILL.md'))?.isSymbolicLink()) throw new Error(`${relative(item, join(listed, 'SKILL.md'))} is a link`)
    const direct = isRealFile(join(listed, 'SKILL.md')) && !throughLink(listed, join(listed, 'SKILL.md'))
    folders.push(...(direct ? [listed] : skillsIn(item, listed)))
  }
  const found = new Map()
  for (const folder of folders) {
    const name = skillName(item, folder)
    if (found.has(name) && found.get(name) !== folder) throw new Error(`two skills are named ${name}`)
    found.set(name, folder)
  }
  return found
}

// The plain file a link inside `plugin` leads to. A repo often links one of its files to another (CLAUDE.md to
// AGENTS.md); a link that leaves the plugin, leads nowhere, or names a folder is refused.
function fileBehind(link, shown, plugin) {
  let target
  try {
    target = realpathSync(link)
  } catch {
    throw new Error(`${shown} is a link to nothing`)
  }
  if (!target.startsWith(plugin + sep)) throw new Error(`${shown} is a link that leaves the plugin`)
  if (!lstatSync(target).isFile()) throw new Error(`${shown} is a link to something that is not a plain file`)
  return target
}

// Copies files and folders, never a link. With `plugin` (the real path of the plugin being copied whole), a link to
// one of the plugin's own files becomes a copy of that file; any other link is refused.
function copyKept(from, to, shown, plugin) {
  const entry = lstatSync(from)
  if (entry.isSymbolicLink()) {
    if (!plugin) throw new Error(`${shown} is a link`)
    copyKept(fileBehind(from, shown, plugin), to, shown)
  } else if (entry.isDirectory()) {
    mkdirSync(to)
    for (const name of readdirSync(from).sort()) {
      const child = join(from, name)
      const childShown = shown ? `${shown}/${name}` : name
      // The plugin's own .git is gone by now; one further in would bring hooks git runs.
      if (plugin && name === '.git') throw new Error(`${childShown} is a git folder inside the plugin`)
      if (!isLitter(name, lstatSync(child))) copyKept(child, join(to, name), childShown, plugin)
    }
  } else if (entry.isFile()) {
    copyFileSync(from, to)
    chmodSync(to, entry.mode & 0o777)
  } else {
    throw new Error(`${shown} is not a plain file`)
  }
}

const MANIFEST_FILES = ['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json']

function licenceFiles(item) {
  return readdirSync(item).filter(name => LICENCE_FILE.test(name) && !isRealFolder(join(item, name))).sort()
}

// Downloads `source` at `commit` into `into`, which it replaces. Only its skill folders and root licence files are
// kept, `<into>/<skill>/...` per skill and licences at `<into>/`; with `whole`, every file, where the plugin has it.
// What is written holds no link.
export async function fetchPlugin({ source, commit, into, download = downloadCommit, whole = false }) {
  parseSource(source)
  if (!COMMIT.test(commit ?? '')) throw new Error(`commit "${commit}" is not a 40-character commit id`)
  if (lstatOrNull(into)?.isSymbolicLink()) throw new Error(`${into} is a link`)
  const work = mkdtempSync(join(tmpdir(), 'agent-setup-fetch-'))
  try {
    const repo = join(work, 'repo')
    mkdirSync(repo)
    extractTarball(await download({ source, commit }), repo)
    for (const file of whole ? MANIFEST_FILES : []) {
      // A manifest that is a link is read as none here, and would be a real one once written.
      if (lstatOrNull(join(repo, file))?.isSymbolicLink()) throw new Error(`${file} is a link`)
    }
    const skills = skillFolders(repo)
    const kept = join(work, 'kept')
    if (whole) {
      rmSync(join(repo, '.git'), { recursive: true, force: true })
      copyKept(repo, kept, '', realpathSync(repo))
      // Links are files now and litter is gone: the skills must still be the ones checked above.
      const written = JSON.stringify([...skillFolders(kept).keys()].sort())
      const checked = JSON.stringify([...skills.keys()].sort())
      if (written !== checked) throw new Error(`its skills are not the same once links are copied: ${written}, not ${checked}`)
    } else {
      if (skills.size === 0) throw new Error(`${source} has no skill folders`)
      mkdirSync(kept)
      for (const [name, folder] of skills) copyKept(folder, join(kept, name), relative(repo, folder) || '.')
      for (const name of licenceFiles(repo)) copyKept(join(repo, name), join(kept, name), name)
    }
    rmSync(into, { recursive: true, force: true })
    mkdirSync(join(into, '..'), { recursive: true })
    copyKept(kept, into, '')
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

const isPlainName = value => typeof value === 'string' && SKILL_NAME.test(value)
const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)

// Marketplace files Codex and Cursor read before Claude's: each could name a git or npm source of its own.
const OTHER_MARKETPLACES = ['.agents/plugins/marketplace.json', '.agents/plugins/api_marketplace.json', '.cursor-plugin/marketplace.json']
// Each agent's own manifest of the plugin, which that agent reads before Claude's.
const OTHER_MANIFESTS = ['.codex-plugin/plugin.json', '.cursor-plugin/plugin.json', '.antigravity-plugin/plugin.json']
const PACKAGE_DEPENDENCIES = ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'bundledDependencies']
const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepare']

// Pi installs the plugin's folder as a package: a package.json must neither fetch nor run anything, nor point Pi at
// folders outside the plugin.
function refuseInstallSteps(pkg) {
  if (!isObject(pkg)) throw new Error('its package.json is not a JSON object')
  for (const key of PACKAGE_DEPENDENCIES) {
    if (key in pkg) throw new Error(`its package.json has ${key}, which an agent could fetch from elsewhere`)
  }
  for (const script of INSTALL_SCRIPTS) {
    if (pkg.scripts?.[script] !== undefined) throw new Error(`its package.json runs a ${script} script`)
  }
  if (pkg.pi === undefined) return
  if (!isObject(pkg.pi)) throw new Error('its package.json has a pi key that is not an object')
  for (const path of Object.values(pkg.pi).flat()) {
    if (typeof path !== 'string' || path.startsWith('/') || path.split('/').includes('..')) {
      throw new Error(`its package.json's pi key names ${JSON.stringify(path)}, which is not a path inside the plugin`)
    }
  }
}

// The names a whole plugin is registered under: its own and its marketplace's, and the plugins it depends on. Each
// agent's plugin system is handed the plugin's folder, so the marketplace must list the plugin at "./", and nothing
// in either file may send an agent elsewhere for files: only what is in the folder was scanned. Throws what stops
// that, as "its ...".
export function pluginManifest(folder, name) {
  const present = file => lstatOrNull(join(folder, file)) !== null
  const read = file => {
    const path = join(folder, file)
    if (!isRealFile(path)) throw new Error(`it has no ${file}`)
    try {
      return JSON.parse(readFileSync(path, 'utf8'))
    } catch {
      throw new Error(`its ${file} is not valid JSON`)
    }
  }
  const plugin = read('.claude-plugin/plugin.json')
  const market = read('.claude-plugin/marketplace.json')
  if (plugin?.name !== name) throw new Error(`its plugin.json names it ${JSON.stringify(plugin?.name)}, not ${name}`)
  for (const file of OTHER_MARKETPLACES) {
    if (present(file)) throw new Error(`its ${file} could send an agent elsewhere for files: only .claude-plugin/marketplace.json may list it`)
  }
  for (const file of OTHER_MANIFESTS.filter(present)) {
    const other = read(file)
    if (other?.name !== name) throw new Error(`its ${file} names it ${JSON.stringify(other?.name)}, not ${name}`)
    if ('dependencies' in other) throw new Error(`its ${file} gives the plugin dependencies: only .claude-plugin/plugin.json may`)
  }
  if (present('package.json')) refuseInstallSteps(read('package.json'))
  if (!isPlainName(market?.name)) throw new Error(`its marketplace name ${JSON.stringify(market?.name)} is not a plain name`)
  const entries = Array.isArray(market.plugins) ? market.plugins : []
  const listed = entries.find(entry => entry?.name === name)
  if (!listed) throw new Error(`its marketplace.json does not list ${name}`)
  if (entries.length !== 1) throw new Error(`its marketplace.json lists ${entries.length} plugins: only ${name} may be there`)
  if (listed.source !== './') throw new Error(`its marketplace.json lists ${name} at ${JSON.stringify(listed.source)}, not "./"`)
  if ('dependencies' in listed) throw new Error('its marketplace.json gives the plugin dependencies: they belong in plugin.json')
  if (market.metadata?.pluginRoot !== undefined) throw new Error('its marketplace.json sets metadata.pluginRoot')
  const dependencies = (plugin.dependencies === undefined ? [] : [plugin.dependencies].flat()).map(given => {
    const at = typeof given === 'string' ? given.lastIndexOf('@') : -1
    const one = at > 0 ? { name: given.slice(0, at), marketplace: given.slice(at + 1) } : given
    // A bare name is looked up in the plugin's own marketplace, which holds nothing else.
    if (!isPlainName(one?.name) || !isPlainName(one?.marketplace)) {
      throw new Error(`its plugin.json has a dependency that names no plugin and marketplace, as "<plugin>@<marketplace>" or {"name", "marketplace"} would: ${JSON.stringify(given)}`)
    }
    return { name: one.name, marketplace: one.marketplace }
  })
  const allowed = market.allowCrossMarketplaceDependenciesOn
  for (const other of allowed === undefined ? [] : [allowed].flat()) {
    if (!dependencies.some(one => one.marketplace === other)) {
      throw new Error(`its marketplace.json allows dependencies on ${JSON.stringify(other)}, which no dependency of the plugin names`)
    }
  }
  return { name, marketplace: market.name, dependencies }
}

// A whole plugin may depend only on whole plugins of this default, under the marketplace name each is registered
// with: an agent then takes the dependency from the folder this tool scanned. `manifests` holds what
// pluginManifest gave for each whole plugin that is fetched. Returns what is wrong, as "it ...".
export function unmetDependencies(name, manifests, plugins) {
  const unmet = []
  for (const { name: other, marketplace } of manifests.get(name)?.dependencies ?? []) {
    const theirs = manifests.get(other)
    if (!plugins[other] || !isWhole(plugins[other])) {
      unmet.push(`it depends on ${other}, which this default does not install whole`)
      continue
    }
    if (theirs && theirs.marketplace !== marketplace) unmet.push(`it depends on ${other} from ${marketplace}, but ${other} is in ${theirs.marketplace}`)
    // No agents listed means every agent.
    const ours = plugins[name].agents
    const their = plugins[other].agents
    if (their && (!ours || ours.some(agent => !their.includes(agent)))) {
      unmet.push(`it depends on ${other}, which is not installed in every agent it is`)
    }
  }
  return unmet
}

// Each agent finds a marketplace by its name, so two whole plugins may not share one. Returns the plugin that
// already holds `name`'s marketplace name, if one does.
function marketplaceTakenBy(name, manifests) {
  const mine = manifests.get(name)?.marketplace
  for (const [other, theirs] of manifests) {
    if (other !== name && theirs.marketplace === mine) return other
  }
  return undefined
}

// The commit a tag points to, from `git ls-remote` lines. An annotated tag lists its own object and the commit it
// peels to (`^{}`), which wins.
export function commitOfTag(listing, tag) {
  const commits = new Map(listing.split('\n').filter(Boolean).map(line => line.split('\t').reverse()))
  return commits.get(`refs/tags/${tag}^{}`) ?? commits.get(`refs/tags/${tag}`)
}

export async function resolveTag({ source, tag }) {
  const { owner, repo } = parseSource(source)
  if (!/^[A-Za-z0-9._+/-]+$/.test(tag ?? '')) throw new Error(`tag "${tag}" is not a plain tag name`)
  const listing = execFileSync(
    'git', ['ls-remote', `https://github.com/${owner}/${repo}`, `refs/tags/${tag}`, `refs/tags/${tag}^{}`],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const commit = commitOfTag(listing, tag)
  if (!commit) throw new Error(`${source} has no tag ${tag}`)
  return commit
}

export function releasesIn(listing, name) {
  const tags = listing.split('\n').filter(Boolean).map(line => line.split('\t')[1].replace('refs/tags/', ''))
  return newestFirst(name, tags).map(tag => ({ tag, commit: commitOfTag(listing, tag) }))
}

export async function listReleases({ source, name }) {
  const { owner, repo } = parseSource(source)
  const listing = execFileSync(
    'git', ['ls-remote', `https://github.com/${owner}/${repo}`, `refs/tags/${name}--v*`],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  )
  return releasesIn(listing, name)
}

// ---- config.json: replace one plugin's entry and nothing else

function endOfValue(text, at) {
  if (text[at] === '"') {
    let i = at + 1
    while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1
    return i + 1
  }
  if (text[at] === '{' || text[at] === '[') {
    let depth = 0
    for (let i = at; i < text.length; i++) {
      if (text[i] === '"') i = endOfValue(text, i) - 1
      else if (text[i] === '{' || text[i] === '[') depth++
      else if ((text[i] === '}' || text[i] === ']') && --depth === 0) return i + 1
    }
  }
  return at + /^[^,}\]\s]*/.exec(text.slice(at))[0].length
}

// Where the value of `key` starts, in the object that starts at `at`.
function memberStart(text, at, key) {
  let i = at + 1
  for (;;) {
    i += /^[\s,]*/.exec(text.slice(i))[0].length
    if (text[i] !== '"') throw new Error(`config.json has no ${key}`)
    const keyEnd = endOfValue(text, i)
    const start = keyEnd + /^\s*:\s*/.exec(text.slice(keyEnd))[0].length
    if (JSON.parse(text.slice(i, keyEnd)) === key) return start
    i = endOfValue(text, start)
  }
}

function entrySpan(text, name) {
  const start = memberStart(text, memberStart(text, text.indexOf('{'), 'plugins'), name)
  return [start, endOfValue(text, start)]
}

const inline = value => {
  if (Array.isArray(value)) return `[${value.map(inline).join(', ')}]`
  if (typeof value === 'object' && value !== null) {
    return `{${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${inline(item)}`).join(', ')}}`
  }
  return JSON.stringify(value)
}

function multiline(entry, indent) {
  const lines = Object.entries(entry).map(([key, value]) => {
    const reasons = Object.entries(key === 'accepted' ? value : {})
    const body = reasons.length > 0
      ? `{\n${reasons.map(([id, reason]) => `${indent}    ${JSON.stringify(id)}: ${JSON.stringify(reason)}`).join(',\n')}\n${indent}  }`
      : inline(value)
    return `${indent}  ${JSON.stringify(key)}: ${body}`
  })
  return `{\n${lines.join(',\n')}\n${indent}}`
}

export function rewriteEntry(text, name, change) {
  const [start, end] = entrySpan(text, name)
  const entry = JSON.parse(text.slice(start, end))
  const next = change(entry)
  if (JSON.stringify(next) === JSON.stringify(entry)) return text
  const indent = /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', start) + 1))[0]
  const wasMultiline = text.slice(start, end).includes('\n')
  const written = wasMultiline || Object.keys(next.accepted ?? {}).length > 0 ? multiline(next, indent) : inline(next)
  return text.slice(0, start) + written + text.slice(end)
}

// ---- approve

const findingLine = (finding, reason) =>
  `  ${finding.id}\n    ${finding.where}: ${finding.text.replace(/^[ \t]+|[ \t]+$/g, '').slice(0, 160)}${reason ? `\n    reason: ${reason}` : ''}`

function skillNamesIn(folder) {
  if (!isRealFolder(folder)) return []
  return readdirSync(folder, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && isRealFile(join(folder, entry.name, 'SKILL.md')))
    .map(entry => entry.name)
}

// The skill names a plugin of the default holds: your own is named by its folder; an outside one, as far as it is
// fetched into plugins/<name>/, by its skill folders, which a whole plugin keeps where it has them.
function skillNamesOf(root, name, plugin) {
  if (!plugin.source) return [name]
  const folder = join(root, 'plugins', name)
  if (isWhole(plugin)) return isRealFolder(folder) ? [...skillFolders(folder).keys()] : []
  return skillNamesIn(folder)
}

// The manifest names of each whole plugin that is fetched into plugins/ and can be read.
export function fetchedManifests(root, plugins) {
  const manifests = new Map()
  for (const [name, plugin] of Object.entries(plugins)) {
    if (!isWhole(plugin)) continue
    try {
      manifests.set(name, pluginManifest(join(root, 'plugins', name), name))
    } catch {
      // Not fetched, or refused: its own approve or check says so.
    }
  }
  return manifests
}

function namesTakenBy(root, plugins, except) {
  const taken = new Map()
  for (const [name, plugin] of Object.entries(plugins)) {
    if (name === except) continue
    let skills
    try {
      skills = skillNamesOf(root, name, plugin)
    } catch (error) {
      throw new Error(`the skills of plugin ${name} in plugins/${name} cannot be read: ${error.message}`)
    }
    for (const skill of skills) taken.set(skill, name)
  }
  return taken
}

// Throws what keeps the plugin fetched into plugins/<name>/ from going in beside the others.
export function refuseClash(root, name, plugins) {
  const plugin = plugins[name]
  const folder = join(root, 'plugins', name)
  if (isWhole(plugin)) {
    const manifests = fetchedManifests(root, plugins)
    try {
      manifests.set(name, pluginManifest(folder, name))
    } catch (error) {
      throw new Error(`plugin ${name} cannot be registered: ${error.message}`)
    }
    const [unmet] = unmetDependencies(name, manifests, plugins)
    if (unmet) throw new Error(`plugin ${name} cannot be registered: ${unmet}`)
    const holder = marketplaceTakenBy(name, manifests)
    if (holder) throw new Error(`plugin ${name} cannot be registered: its marketplace name ${manifests.get(name).marketplace} is also plugin ${holder}'s`)
  }
  const taken = namesTakenBy(root, plugins, name)
  for (const skill of skillNamesOf(root, name, plugin)) {
    if (taken.has(skill)) throw new Error(`skill name "${skill}" is already taken by plugin "${taken.get(skill)}"`)
  }
}

function changesBetween(oldFolder, newFolder) {
  const work = mkdtempSync(join(tmpdir(), 'agent-setup-diff-'))
  try {
    if (oldFolder) copyKept(oldFolder, join(work, 'a'), '')
    else mkdirSync(join(work, 'a'))
    copyKept(newFolder, join(work, 'b'), '')
    // With a repository in reach (GIT_DIR in a git hook, or a temporary folder inside a checkout) git would obey the
    // plugin's own .gitattributes, which can turn any file into "Binary files differ". A moved file is shown whole.
    const ownEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
    const diff = spawnSync('git', [
      '-c', `core.attributesFile=${devNull}`,
      'diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--no-prefix', '--no-renames', '--', 'a', 'b',
    ], {
      cwd: work, encoding: 'utf8', maxBuffer: 1 << 28,
      env: { ...ownEnv, GIT_CEILING_DIRECTORIES: dirname(work), GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' },
    })
    if (diff.status !== 0 && diff.status !== 1) throw new Error(`git diff failed: ${diff.stderr}`)
    return diff.stdout
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

// `approved` is the checksum on record. Files kept now that it does not cover were never read: when a plugin
// approved by its skills is installed whole, every file is shown, not only what changed.
async function showChanges({ source, earlier, approved, commit, checksum, folder, download, whole, print }) {
  const { owner, repo } = parseSource(source)
  const work = mkdtempSync(join(tmpdir(), 'agent-setup-earlier-'))
  try {
    const old = join(work, 'old')
    const covered = sum => sum === approved
    const unread = approved
      ? 'The files kept now are not the ones approved before; showing every file instead.'
      : 'No checksum is on record, so nothing says which files were read; showing every file instead.'
    let fetchedEarlier = false
    if (earlier && earlier !== commit) {
      try {
        await fetchPlugin({ source, commit: earlier, into: old, download, whole })
        fetchedEarlier = covered(treeChecksum(old))
        if (!fetchedEarlier) print(unread)
      } catch (error) {
        print(`The approved commit ${earlier} could not be fetched (${error.message}); showing every file instead.`)
      }
    } else if (earlier && !covered(checksum)) {
      print(approved ? 'The commit is the one approved before, but the files kept are not; showing every file instead.' : unread)
    }
    if (earlier === commit && covered(checksum)) print('The commit is the one approved before: no text changed.')
    else print(fetchedEarlier ? `Text changes since ${earlier}:\n${changesBetween(old, folder)}` : `All files:\n${changesBetween(null, folder)}`)
    print(earlier && earlier !== commit
      ? `https://github.com/${owner}/${repo}/compare/${earlier}...${commit}`
      : `https://github.com/${owner}/${repo}/commit/${commit}`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

// Fetches an outside plugin at its tag's commit, or its newest release's if it follows them (or reads your own), scans
// it, shows what a person must read, and records the commit, the checksum of the files kept, the findings, and the
// release's tag in config.json.
export async function approve({
  root, name, resolveTag: resolve = resolveTag, listReleases: list = listReleases, download = downloadCommit,
  print: show = console.log,
}) {
  // Plugin text reaches the owner's terminal only with its control characters escaped.
  const print = line => show(escapeControls(line))
  const { plugins } = loadDefault(root)
  const plugin = plugins[name]
  if (!plugin) throw new Error(`no plugin named ${name} in config/config.json`)
  const folder = join(root, 'plugins', name)
  let tag
  let commit
  let checksum
  if (plugin.source) {
    if (follows(plugin)) {
      const [newest] = await list({ source: plugin.source, name })
      if (!newest) throw new Error(`plugin ${name} has no release: its tag must look like ${name}--v1.2.3`)
      ;({ tag, commit } = newest)
    } else {
      commit = await resolve({ source: plugin.source, tag: plugin.tag })
    }
    await fetchPlugin({ source: plugin.source, commit, into: folder, download, whole: isWhole(plugin) })
    // The same commit can give other bytes (GitHub's archives apply export-subst), so what is scanned here is pinned.
    checksum = treeChecksum(folder)
    refuseClash(root, name, plugins)
  }
  if (tag && tag !== plugin.tag) print(`${name}: ${plugin.tag} → ${tag}`)
  const findings = scan(folder)
  const accepted = Object.fromEntries(findings.map(finding => [finding.id, plugin.accepted[finding.id] ?? '']))
  print(findings.length === 0
    ? `${name}: no findings`
    : `${name}: ${findings.length} finding(s)\n${findings.map(finding => findingLine(finding, accepted[finding.id])).join('\n')}`)
  if (plugin.source) {
    await showChanges({
      source: plugin.source, earlier: plugin.commit, approved: plugin.checksum, commit, checksum, folder, download,
      whole: isWhole(plugin), print,
    })
  }
  const path = join(root, 'config/config.json')
  const before = readFileSync(path, 'utf8')
  const after = rewriteEntry(before, name, entry => {
    const next = {}
    for (const [key, value] of Object.entries(entry)) {
      next[key] = key === 'tag' ? (tag ?? value) : key === 'commit' ? (commit ?? value) : key === 'checksum' ? (checksum ?? value) : key === 'accepted' ? accepted : value
    }
    if (commit && !('commit' in next)) next.commit = commit
    if (checksum && !('checksum' in next)) next.checksum = checksum
    if (!('accepted' in next) && findings.length > 0) next.accepted = accepted
    return next
  })
  JSON.parse(after)
  writeFileSync(path, after)
  try {
    loadDefault(root)
  } catch (error) {
    writeFileSync(path, before)
    throw error
  }
  const unexplained = Object.values(accepted).filter(reason => reason.trim() === '').length
  if (unexplained > 0) print(`Write a reason for each of the ${unexplained} finding(s) in config/config.json, or drop the plugin.`)
  return { commit, checksum, findings, accepted }
}

// What CI runs on every PR: re-fetches each outside plugin at its commit, scans every plugin, and lists what
// stops the merge. Each plugin's trouble is listed, and the others still checked.
export async function checkAll({ root, resolveTag: resolve = resolveTag, download = downloadCommit }) {
  let plugins
  try {
    ;({ plugins } = loadDefault(root))
  } catch (error) {
    if (error instanceof ConfigError) return [{ plugin: 'config', why: error.message }]
    throw error
  }
  const problems = []
  const skillOwners = new Map()
  const manifests = new Map()
  for (const [name, plugin] of Object.entries(plugins)) {
    const fail = why => problems.push({ plugin: name, why })
    const folder = join(root, 'plugins', name)
    if (plugin.source) {
      if (!plugin.commit) {
        fail('has no commit: run plugin approve')
        continue
      }
      try {
        const current = await resolve({ source: plugin.source, tag: plugin.tag })
        if (current !== plugin.commit) fail(`tag ${plugin.tag} now points to ${current}, not the approved ${plugin.commit}`)
        await fetchPlugin({ source: plugin.source, commit: plugin.commit, into: folder, download, whole: isWhole(plugin) })
      } catch (error) {
        fail(`cannot be checked: ${error.message}`)
        continue
      }
      const fetched = treeChecksum(folder)
      if (!plugin.checksum) fail('has no checksum: run plugin approve')
      else if (fetched !== plugin.checksum) fail(`its files at ${plugin.commit} have checksum ${fetched}, not the approved ${plugin.checksum}`)
      if (isWhole(plugin)) {
        try {
          manifests.set(name, pluginManifest(folder, name))
        } catch (error) {
          fail(`cannot be registered: ${error.message}`)
        }
      }
    }
    const found = new Map(scan(folder).map(finding => [finding.id, finding]))
    for (const [id, finding] of found) {
      if (!plugin.accepted[id]?.trim()) fail(`finding with no reason: ${id} (${finding.where}: ${escapeControls(finding.text.replace(/^[ \t]+|[ \t]+$/g, '').slice(0, 100))})`)
    }
    for (const id of Object.keys(plugin.accepted)) {
      if (!found.has(id)) fail(`accepted finding no longer exists: ${id}`)
    }
    let skills = []
    try {
      skills = skillNamesOf(root, name, plugin)
    } catch (error) {
      fail(`its skills cannot be read: ${error.message}`)
    }
    for (const skill of skills) {
      if (skillOwners.has(skill)) fail(`skill name "${skill}" is also in plugin "${skillOwners.get(skill)}"`)
      else skillOwners.set(skill, name)
    }
  }
  const seen = new Map()
  for (const [name, { marketplace }] of manifests) {
    for (const unmet of unmetDependencies(name, manifests, plugins)) problems.push({ plugin: name, why: `cannot be registered: ${unmet}` })
    if (seen.has(marketplace)) problems.push({ plugin: name, why: `cannot be registered: its marketplace name ${marketplace} is also plugin ${seen.get(marketplace)}'s` })
    else seen.set(marketplace, name)
  }
  return problems
}
