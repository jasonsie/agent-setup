import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkAll, fetchedManifests, fetchPlugin, refuseClash, unmetDependencies } from './approve.js'
import { follows, isWhole, loadDefault } from './config.js'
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

// What stops the merge: what `checkAll` finds or, once every plugin is fetched and sound by itself, what a device would
// refuse of config.json's versions together.
export async function checkPlugins({ root, ...network }) {
  const problems = await checkAll({ root, ...network })
  if (problems.length > 0) return problems
  return leftOnDevice(root, loadDefault(root).plugins).map((why) => ({ plugin: 'on a device', why }))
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

// Puts these releases, a map from plugin name to release, in place of what is staged, all together, and returns why
// they cannot stay there; when they cannot, what was staged is back.
async function swapIn({ folder, plugins, releases, download, aside }) {
  const swaps = []
  for (const [name, { commit }] of releases) {
    const { source } = plugins[name]
    // Outside any catch: a network failure stops the build, and never counts against a release.
    const bytes = await download({ source, commit })
    const from = { source, commit, download: async () => bytes, whole: isWhole(plugins[name]) }
    swaps.push({ name, from, into: join(folder, 'plugins', name), old: join(aside, name) })
  }
  for (const { into, old } of swaps) renameSync(into, old)
  let reasons
  try {
    for (const { from, into } of swaps) await fetchPlugin({ ...from, into })
    reasons = swaps.flatMap(({ name }) => whyHold({ root: folder, name, plugins }))
  } catch (error) {
    reasons = [error.message]
  }
  for (const { into, old } of swaps) {
    if (reasons.length > 0) {
      rmSync(into, { recursive: true, force: true })
      renameSync(old, into)
    } else rmSync(old, { recursive: true, force: true })
  }
  return reasons
}

// Swaps each following plugin staged in `folder` for its newest release that needs nobody. `last` is the last
// release's build.json: devices have its versions, so going back from one that is still tagged stops the build.
// Returns `followed`, what ships and what is held, and `seen`, the releases there were to choose from.
export async function takeNewest({ folder, plugins, last, list, download, print }) {
  const following = []
  for (const [name, { source, tag, commit }] of Object.entries(plugins).filter(([, entry]) => follows(entry))) {
    const newer = (await list({ source, name })).filter((release) => isNewer(name, release.tag, tag))
    const shipped = last?.followed?.[name]?.tag
    const had = newer.find((release) => release.tag === shipped)
    const pulled = !had && isNewer(name, shipped, tag)
    following.push({ name, tag, newer, had, pulled, taken: { tag, commit }, reasons: new Map() })
  }
  // A release may be tried more than once.
  const downloads = new Map()
  const downloadOnce = async ({ source, commit }) => {
    const key = `${source}@${commit}`
    if (!downloads.has(key)) downloads.set(key, await download({ source, commit }))
    return downloads.get(key)
  }
  // Beside `folder`, not in it, so it is never part of the bundle.
  const aside = mkdtempSync(join(dirname(folder), 'aside-'))
  const take = async (releases) => {
    const reasons = await swapIn({ folder, plugins, releases, download: downloadOnce, aside })
    if (reasons.length === 0) for (const one of following) one.taken = releases.get(one.name) ?? one.taken
    return reasons
  }
  const pick = (choose) => new Map(following.map((one) => [one.name, choose(one)]).filter(([, release]) => release))
  const ahead = ({ name, newer, taken }) => newer.filter((release) => isNewer(name, release.tag, taken.tag))
  try {
    // A release has to fit what ships beside it, and config.json's versions may be months old. So all the newest go in
    // together first, as two may need each other. When one is held, what devices have goes in instead, together too.
    const together = await take(pick(({ newer }) => newer[0]))
    if (together.length > 0) {
      // A shipped release whose tag is gone gives way to the newest one left that fits, not straight to config.json's.
      // Past its oldest, `pick` leaves the plugin out, so the last turn has config.json's version of it.
      const furthest = Math.max(0, ...following.filter(({ pulled }) => pulled).map(({ newer }) => newer.length))
      for (let back = 0; back <= furthest; back++) {
        const reasons = await take(pick(({ had, pulled, newer }) => (pulled ? newer[back] : had)))
        if (reasons.length === 0) break
      }
    }
    // From there one at a time, round after round until nothing moves: one plugin's move can make room for another's.
    let moved
    do {
      moved = false
      for (const one of following) {
        for (const release of ahead(one)) {
          const reasons = await take(new Map([[one.name, release]]))
          one.reasons.set(release.tag, reasons)
          if (reasons.length === 0) {
            moved = true
            break
          }
        }
      }
    } while (moved)
  } finally {
    rmSync(aside, { recursive: true, force: true })
  }
  const followed = {}
  const seen = {}
  for (const one of following) {
    const { name, newer, taken, reasons } = one
    const held = ahead(one)
    for (const { tag } of held) print(oneLine(`${name} ${shownVersion(name, tag)} is held back: ${reasons.get(tag).join('; ')}`))
    followed[name] = { ...taken, ...(held.length > 0 && { held: held[0] }) }
    seen[name] = newer
  }
  for (const { name, had, taken } of following) {
    if (had && isNewer(name, had.tag, taken.tag)) {
      throw new Error(`plugin ${name} would go back from ${shownVersion(name, had.tag)} to ${shownVersion(name, taken.tag)} on every device, so nothing is built. In the agent-setup repo: node bin/agent-setup.js plugin approve ${name}`)
    }
  }
  for (const { name, tag, taken } of following) print(`${name} ${shownVersion(name, taken.tag)} (config.json has ${shownVersion(name, tag)})`)
  return { followed, seen }
}

// What CI has not looked at: for each following plugin, a release newer than config.json's that is new, gone or at
// another commit since `built`, the last release's build.json. A held release is in its `seen`, so it is no news.
export async function unseenReleases({ plugins, built, list }) {
  const news = []
  for (const [name, { source, tag }] of Object.entries(plugins).filter(([, entry]) => follows(entry))) {
    const newer = (releases) => releases.filter((release) => isNewer(name, release.tag, tag))
    const now = newer(await list({ source, name }))
    const then = newer(built.seen?.[name] ?? [])
    const notIn = (releases) => ({ tag, commit }) => !releases.some((one) => one.tag === tag && one.commit === commit)
    const changed = now.find(notIn(then)) ?? then.find(notIn(now))
    if (changed) news.push({ name, tag: changed.tag })
  }
  return news
}
