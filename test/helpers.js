import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
