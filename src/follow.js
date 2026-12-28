import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fetchedManifests, fetchPlugin, refuseClash, unmetDependencies } from './approve.js'
import { follows, isWhole } from './config.js'
import { plan } from './plan.js'
import { isNewer, shownVersion } from './releases.js'
import { scan } from './scan.js'
import { MARKER, renderWhichSkill, skillCards } from './whichSkill.js'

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

// The build writes a release's descriptions into the which-skill table, each on one line, so a command wrapped in the
// plugin's own file, which its scan passes, is whole there.
function rowFindings(root, name, plugins) {
  const folder = mkdtempSync(join(tmpdir(), 'agent-setup-row-'))
  try {
    const cards = skillCards(join(root, 'plugins'), { [name]: plugins[name] })
    writeFileSync(join(folder, 'SKILL.md'), renderWhichSkill(MARKER, cards))
    return scan(folder)
  } finally {
    rmSync(folder, { recursive: true, force: true })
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
    for (const { rule } of rowFindings(root, name, plugins)) reasons.push(`no reason yet for ${rule} in its row of the which-skill table`)
  } catch (error) {
    // Nothing here uses the network, so an error comes from the release's own files: the others must still ship.
    reasons.push(error.message)
  }
  return reasons
}

// The build log is public, and a line break from a plugin's file name could start a line GitHub runs as a command.
const oneLine = (text) => text.replace(/\s+/g, ' ')

// Puts the release in place of what is staged and returns why it cannot stay there; when it cannot, what was staged
// is back.
async function swapIn({ folder, name, plugins, commit, bytes, aside }) {
  const into = join(folder, 'plugins', name)
  const old = join(aside, name)
  const { source } = plugins[name]
  renameSync(into, old)
  let reasons
  try {
    await fetchPlugin({ source, commit, into, download: async () => bytes, whole: isWhole(plugins[name]) })
    reasons = whyHold({ root: folder, name, plugins })
  } catch (error) {
    reasons = [error.message]
  }
  if (reasons.length === 0) rmSync(old, { recursive: true, force: true })
  else {
    rmSync(into, { recursive: true, force: true })
    renameSync(old, into)
  }
  return reasons
}

// Swaps each following plugin staged in `folder` for its newest release that needs nobody. `last` is the last
// release's build.json: devices have its versions, so going back from one that is still tagged stops the build.
export async function takeNewest({ folder, plugins, last, list, download, print }) {
  const followed = {}
  const shipped = []
  // Beside `folder`, not in it, so it is never part of the bundle.
  const aside = mkdtempSync(join(dirname(folder), 'aside-'))
  try {
    for (const [name, plugin] of Object.entries(plugins).filter(([, entry]) => follows(entry))) {
      const { source, tag } = plugin
      const releases = await list({ source, name })
      const newer = releases.filter((release) => isNewer(name, release.tag, tag))
      let taken = { tag, commit: plugin.commit }
      for (const release of newer) {
        // Outside any catch: a network failure stops the build, and never counts against the release.
        const bytes = await download({ source, commit: release.commit })
        const reasons = await swapIn({ folder, name, plugins, commit: release.commit, bytes, aside })
        if (reasons.length === 0) {
          taken = { tag: release.tag, commit: release.commit }
          break
        }
        print(oneLine(`${name} ${shownVersion(name, release.tag)} is held back: ${reasons.join('; ')}`))
      }
      const had = last?.followed?.[name]?.tag
      if (isNewer(name, had, taken.tag) && releases.some((release) => release.tag === had)) {
        throw new Error(`plugin ${name} would go back from ${shownVersion(name, had)} to ${shownVersion(name, taken.tag)} on every device, so nothing is built. In the agent-setup repo: node bin/agent-setup.js plugin approve ${name}`)
      }
      if (newer.length > 0 && newer[0].tag !== taken.tag) taken.held = { tag: newer[0].tag, commit: newer[0].commit }
      followed[name] = taken
      shipped.push(`${name} ${shownVersion(name, taken.tag)} (config.json has ${shownVersion(name, tag)})`)
    }
  } finally {
    rmSync(aside, { recursive: true, force: true })
  }
  for (const line of shipped) print(line)
  return followed
}

// The releases CI has not looked at: for each following plugin its newest, unless `built`, the last release's
// build.json, records it as held back or, with nothing held, as the one that shipped.
export async function unseenReleases({ plugins, built, list }) {
  const news = []
  for (const [name, { source, tag }] of Object.entries(plugins).filter(([, entry]) => follows(entry))) {
    const newest = (await list({ source, name })).find((release) => isNewer(name, release.tag, tag))
    if (!newest) continue
    const had = built.followed?.[name]
    const seen = had?.held ?? had
    if (newest.tag !== seen?.tag || newest.commit !== seen.commit) news.push({ name, tag: newest.tag })
  }
  return news
}
