import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fetchedManifests, refuseClash, unmetDependencies } from './approve.js'
import { plan } from './plan.js'
import { scan } from './scan.js'

// What `plan` would leave off a device with nothing on it: each entry would end every device's run with exit 1.
function leftOnDevice(root, plugins) {
  const home = mkdtempSync(join(tmpdir(), 'agent-setup-home-'))
  try {
    const wanted = { settings: {}, mcp: {}, rules: Buffer.alloc(0), dotfiles: {}, plugins }
    return plan({ wanted, root, home, backups: join(home, 'backups'), filesOnly: true }).left.map(({ why }) => why)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

// Why the release fetched into plugins/<name>/ needs a person before it ships. The build log is public, so a finding
// is named by its rule and place, never its text.
export function whyHold({ root, name, plugins }) {
  const reasons = []
  try {
    refuseClash(root, name, plugins)
    const manifests = fetchedManifests(root, plugins)
    for (const other of manifests.keys()) {
      for (const unmet of unmetDependencies(other, manifests, plugins)) reasons.push(`plugin ${other} cannot be registered: ${unmet}`)
    }
    reasons.push(...leftOnDevice(root, plugins))
    for (const { id, rule, where } of scan(join(root, 'plugins', name))) {
      if (!plugins[name].accepted[id]?.trim()) reasons.push(`no reason yet for ${rule} ${where}`)
    }
  } catch (error) {
    // Nothing here uses the network, so an error comes from the release's own files: the others must still ship.
    reasons.push(error.message)
  }
  return reasons
}
