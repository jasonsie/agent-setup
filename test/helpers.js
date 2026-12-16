import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after } from 'node:test'

const made = []

// A folder whose name holds a space, so unquoted paths break.
export function tempFolder(label = 'folder') {
  const folder = mkdtempSync(join(tmpdir(), `agent setup ${label} `))
  made.push(folder)
  return folder
}

after(() => {
  for (const folder of made) {
    rmSync(folder, { recursive: true, force: true })
  }
})

export function put(folder, files) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(folder, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
}

export const runnable = (path) => chmodSync(path, 0o755)

// A default config in memory plus the plugin folders its plan reads from `root`.
// plugins: { name: { skills?: [names] (an outside plugin), agents?, source? } }; without skills it is one skill at the root.
export function makeDefault(plugins = {}) {
  const root = tempFolder('root')
  const wanted = {
    settings: {}, mcp: {}, rules: Buffer.from('my rules\n'),
    dotfiles: { ghostty: { to: '.config/ghostty', files: [{ path: 'config', data: Buffer.from('font-size = 14\n'), mode: 0o644 }] } },
    plugins: {},
  }
  for (const [name, { skills, agents, source }] of Object.entries(plugins)) {
    wanted.plugins[name] = { ...(agents && { agents }), ...((source || skills) && { source: source ?? 'github:x/y' }) }
    if (skills) {
      put(root, { [`plugins/${name}/LICENSE`]: 'MIT', ...Object.fromEntries(skills.map((s) => [`plugins/${name}/${s}/SKILL.md`, `# ${s}`])) })
    } else {
      put(root, { [`plugins/${name}/SKILL.md`]: `# ${name}` })
    }
  }
  return { root, wanted }
}

export function makeDevice() {
  const home = join(tempFolder('home'), 'my home')
  mkdirSync(home)
  return { home, backups: join(tempFolder('state'), 'backups', 't1') }
}

// Every path under a folder, links shown by target, for comparing a device before and after.
export function snapshot(folder) {
  const out = {}
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name)
      const key = full.slice(folder.length)
      if (entry.isSymbolicLink()) out[key] = `-> ${readlinkSync(full)}`
      else if (entry.isDirectory()) { out[key] = 'dir'; walk(full) }
      else out[key] = readFileSync(full, 'utf8')
    }
  }
  walk(folder)
  return out
}
