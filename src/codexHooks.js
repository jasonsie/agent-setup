import { isDeepStrictEqual } from 'node:util'
import { Unreadable } from './settings.js'

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const isGroup = (group) => isObject(group) && Array.isArray(group.hooks)
const isGroupList = (groups) => Array.isArray(groups) && groups.every(isGroup)
const has = (groups, group) => groups.some((one) => isDeepStrictEqual(one, group))

// Codex's hook file: { hooks: { <event>: [ { matcher?, hooks: [...] }, ... ] } }.
function readLive(text) {
  if (text.trim() === '') return {}
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new Unreadable('not valid JSON')
  }
  if (!isObject(data)) throw new Unreadable('not a JSON object')
  if ('hooks' in data && !isObject(data.hooks)) throw new Unreadable('its hooks is not an object')
  for (const [event, groups] of Object.entries(data.hooks ?? {})) {
    if (!isGroupList(groups)) throw new Unreadable(`its ${event} is not a list of hook groups`)
  }
  return data
}

// A plugin's hooks by event, or null when its file is in another shape.
function eventsOf(file) {
  if (!isObject(file) || !isObject(file.hooks)) return null
  const fine = ([event, groups]) => event !== '__proto__' && isGroupList(groups)
  return Object.entries(file.hooks).every(fine) ? file.hooks : null
}

// Adds each plugin's hook groups to the text of ~/.codex/hooks.json and takes away the ones this tool added earlier
// that a plugin no longer has. Codex ties a hook's trust to its place in the file (event, group index, hook index),
// so every other group keeps its place: a changed group of a plugin takes the place of the one it replaces, a new
// one is appended, and one that is not ours (Herdr's, the device's own) is never moved or removed. Only a group
// taken away for good moves the groups after it.
//   wanted:  { <plugin>: the parsed hooks/codex.json }
//   claimed: { <plugin>: { <event>: [group, ...] } }, the groups this tool added
// Returns the new text (the same text when nothing changes), the new claims, and the plugins whose file is in
// another shape. Throws Unreadable when the text is not Codex's hook file.
export function mergeCodexHooks(text, wanted, claimed = {}) {
  const data = readLive(text)
  const live = data.hooks ?? {}
  const next = {}
  const left = []
  let changed = false
  for (const plugin of new Set([...Object.keys(claimed), ...Object.keys(wanted)])) {
    const want = Object.hasOwn(wanted, plugin) ? eventsOf(wanted[plugin]) : {}
    const mine = Object.hasOwn(claimed, plugin) ? claimed[plugin] : {}
    if (want === null) {
      left.push({ plugin, why: `hooks/codex.json of plugin ${plugin} is not in the shape of a Codex hooks file` })
      if (Object.keys(mine).length) next[plugin] = structuredClone(mine)
      continue
    }
    const kept = {}
    for (const event of new Set([...Object.keys(mine), ...Object.keys(want)])) {
      const groups = Object.hasOwn(live, event) ? live[event] : []
      const wantHere = Object.hasOwn(want, event) ? want[event] : []
      const mineHere = Object.hasOwn(mine, event) ? mine[event] : []
      // The places of our groups that go, first to last.
      const freed = mineHere
        .filter((group) => !has(wantHere, group))
        .map((group) => groups.findIndex((one) => isDeepStrictEqual(one, group)))
        .filter((at) => at !== -1)
        .sort((a, b) => a - b)
      const keptHere = []
      const added = []
      for (const group of wantHere) {
        if (has(keptHere, group)) continue
        const present = has(groups, group)
        // There and not ours: the device's own, or another plugin's. It is left, and not claimed.
        if (present && !has(mineHere, group)) continue
        if (!present) added.push(structuredClone(group))
        keptHere.push(structuredClone(group))
      }
      const reused = Math.min(freed.length, added.length)
      for (let index = 0; index < reused; index++) groups[freed[index]] = added[index]
      for (const at of freed.slice(reused).reverse()) groups.splice(at, 1)
      groups.push(...added.slice(reused))
      if (freed.length > 0 || added.length > 0) changed = true
      const emptied = freed.length > reused && groups.length === 0
      if (groups.length > 0) live[event] = groups
      else if (emptied) delete live[event]
      if (keptHere.length > 0) kept[event] = keptHere
    }
    if (Object.keys(kept).length > 0) next[plugin] = kept
  }
  if (!changed) return { text, claimed: next, left }
  data.hooks = live
  return { text: JSON.stringify(data, null, 2) + '\n', claimed: next, left }
}
