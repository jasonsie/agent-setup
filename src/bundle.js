import { execFileSync } from 'node:child_process'
import {
  cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { downloadCommit, fetchPlugin, listReleases, rewriteEntry } from './approve.js'
import { isWhole, loadDefault } from './config.js'
import { isLitter, treeChecksum } from './files.js'
import { takeNewest } from './follow.js'
import { renderWhichSkill, skillCards } from './whichSkill.js'

const TOOL_PARTS = ['bin', 'src', 'vendor', 'config', 'dotfiles', 'LICENSE']
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/
const REPOSITORY = /^(?:github:|https:\/\/github\.com\/|git\+https:\/\/github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?$/

// macOS's tar would add AppleDouble `._` files to the bundle.
const TAR_ENV = { ...process.env, COPYFILE_DISABLE: '1' }

// Builds `out`: everything under package/, with package/build.json holding the version, each plugin's checksum and
// what `takeNewest` returns.
// An outside plugin is fetched at its approved commit, or at a newer release when it follows them; your own is copied
// from root. `last` is the folder of the last release's bundle, unpacked.
export async function build({
  root, version, out, last, download = downloadCommit, listReleases: list = listReleases, print = console.log,
}) {
  if (!VERSION.test(version ?? '')) throw new Error(`version "${version}" is not a plain version`)
  // A guard that is silently off would let devices go back.
  const before = last === undefined ? undefined : readUnpacked(last)
  const { plugins } = loadDefault(root)
  const stage = mkdtempSync(join(tmpdir(), 'agent-setup-build-'))
  try {
    const folder = join(stage, 'package')
    mkdirSync(join(folder, 'plugins'), { recursive: true })
    for (const part of TOOL_PARTS) {
      if (existsSync(join(root, part))) cpSync(join(root, part), join(folder, part), { recursive: true, verbatimSymlinks: true })
    }
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ ...manifest, version }, null, 2) + '\n')
    for (const [name, plugin] of Object.entries(plugins)) {
      const into = join(folder, 'plugins', name)
      if (plugin.source) {
        if (!plugin.commit) throw new Error(`plugin ${name} has no commit: run plugin approve`)
        if (!plugin.checksum) throw new Error(`plugin ${name} has no checksum: run plugin approve`)
        await fetchPlugin({ source: plugin.source, commit: plugin.commit, into, download, whole: isWhole(plugin) })
        // Only the bytes CI scanned go in the bundle.
        const checksum = treeChecksum(into)
        if (checksum !== plugin.checksum) {
          throw new Error(`plugin ${name}: its files at ${plugin.commit} have checksum ${checksum}, not the approved ${plugin.checksum}`)
        }
      } else {
        const kept = (path) => !isLitter(basename(path), lstatSync(path))
        cpSync(join(root, 'plugins', name), into, { recursive: true, verbatimSymlinks: true, filter: kept })
      }
    }
    const { followed, seen } = await takeNewest({ folder, plugins, last: before, list, download, print })
    // Its table lists every other plugin's skills, so it is written once they are final, before its checksum.
    const TABLE = 'which-skill'
    if (plugins[TABLE]) {
      const frame = join(folder, 'plugins', TABLE, 'SKILL.md')
      writeFileSync(frame, renderWhichSkill(readFileSync(frame, 'utf8'), skillCards(join(folder, 'plugins'), plugins)))
    }
    const checksums = Object.fromEntries(Object.keys(plugins).map((name) => [name, treeChecksum(join(folder, 'plugins', name))]))
    writeFileSync(join(folder, 'build.json'), JSON.stringify({ version, plugins: checksums, followed, seen }, null, 2) + '\n')
    // Devices and cloud/environment.sh read the version taken from the bundle's own config.json.
    const config = join(folder, 'config/config.json')
    let text = readFileSync(config, 'utf8')
    for (const [name, { tag, commit }] of Object.entries(followed)) {
      text = rewriteEntry(text, name, (entry) => ({ ...entry, tag, commit, checksum: checksums[name] }))
    }
    writeFileSync(config, text)
    mkdirSync(join(resolve(out), '..'), { recursive: true })
    execFileSync('tar', ['-czf', resolve(out), '-C', stage, 'package'], { env: TAR_ENV, stdio: 'pipe' })
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

// The build.json of a folder, or null when it has none or it is not one.
export function readBuild(root) {
  try {
    const found = JSON.parse(readFileSync(join(root, 'build.json'), 'utf8'))
    const plugins = found?.plugins
    const valid = typeof found?.version === 'string' && plugins && typeof plugins === 'object' && !Array.isArray(plugins)
    return valid && Object.values(plugins).every((checksum) => typeof checksum === 'string') ? found : null
  } catch {
    return null
  }
}

export function readUnpacked(folder) {
  const built = readBuild(folder)
  if (!built) throw new Error(`${folder} is not an unpacked bundle`)
  return built
}

// Each plugin in a folder's config.json with its tag, which your own do not have; {} when it cannot be read.
export function pluginTags(folder) {
  try {
    const { plugins = {} } = JSON.parse(readFileSync(join(folder, 'config/config.json'), 'utf8'))
    return Object.fromEntries(Object.entries(plugins).map(([name, entry]) => [name, entry?.tag]))
  } catch {
    return {}
  }
}

// Names whose folder is missing or differs from build.json. A plugin in the config that build.json does not list
// has nothing to match, so it counts too.
export function alteredPlugins(root, built) {
  const names = new Set([...Object.keys(built.plugins), ...Object.keys(pluginTags(root))])
  return [...names].filter((name) => {
    try {
      return treeChecksum(join(root, 'plugins', name)) !== built.plugins[name]
    } catch {
      return true // missing, or holds a link
    }
  })
}

function releaseUrl(repository, version) {
  const text = typeof repository === 'string' ? repository : repository?.url
  const match = REPOSITORY.exec(text ?? '')
  if (!match) throw new Error(`repository "${text}" is not a GitHub repository`)
  if (version !== undefined && !VERSION.test(version)) throw new Error(`version "${version}" is not a plain version`)
  // The tag is v plus the version; `update v1.2.0` names the same release as `update 1.2.0`.
  const path = version === undefined ? 'releases/latest/download' : `releases/download/v${version.replace(/^v/, '')}`
  return `https://github.com/${match[1]}/${path}/agent-setup.tgz`
}

// Downloads a release (or AGENT_SETUP_BUNDLE, which stands in for its URL in tests) and unpacks it into a new
// folder. Returns the unpacked package folder; its parent is the caller's to delete.
export function fetchBundle({ repository, version, env = process.env }) {
  const source = env.AGENT_SETUP_BUNDLE ? resolve(env.AGENT_SETUP_BUNDLE) : releaseUrl(repository, version)
  const work = mkdtempSync(join(tmpdir(), 'agent-setup-bundle-'))
  // npm's cache goes in the work folder, so a run that only reads (check) leaves nothing under ~/.npm.
  const npmEnv = { ...env, npm_config_cache: join(work, 'npm-cache'), npm_config_update_notifier: 'false' }
  try {
    execFileSync('npm', ['pack', source, '--prefer-online', '--ignore-scripts', '--loglevel=error'], { cwd: work, stdio: 'pipe', env: npmEnv })
    const packed = readdirSync(work).filter((name) => name.endsWith('.tgz'))
    if (packed.length !== 1) throw new Error('npm pack did not make one file')
    execFileSync('tar', ['-xzf', join(work, packed[0]), '-C', work], { stdio: 'pipe', env: TAR_ENV })
    rmSync(join(work, packed[0]))
    const folder = join(work, 'package')
    if (!statSync(folder).isDirectory() || !readBuild(folder)) throw new Error('the download is not an agent-setup bundle')
    return folder
  } catch (error) {
    rmSync(work, { recursive: true, force: true })
    const detail = error.stderr?.toString().trim()
    throw new Error(`cannot get ${source}: ${detail || error.message}`)
  }
}
