import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { APPS } from './apps.js'
import { skillFolders } from './approve.js'
import { isWhole } from './config.js'

// loadDefault fills `agents` with every agent when a plugin names none: only a shorter list is worth a note.
const ALL_AGENTS = Object.keys(APPS).length
export const MARKER = '`<generated table>`'

// The text of top-level `key` in frontmatter lines: one line, a value wrapped over indented lines, or a `|` or `>`
// block, folded to one line since the table shows one. '' when absent.
function scalar(head, key) {
  for (const [index, line] of head.entries()) {
    const colon = line.indexOf(':')
    if (colon === -1 || /^\s/.test(line) || line.slice(0, colon).trim() !== key) continue
    const raw = line.slice(colon + 1).trim()
    // A quote ends where its string does, so a ` #` inside it is text, not a comment.
    let value = (raw.match(/^"(?:[^"\\]|\\.)*"|^'(?:[^']|'')*'/) ?? [raw.split(' #')[0].trim()])[0]
    const rest = []
    for (const more of head.slice(index + 1)) {
      if (more.trim() && !/^\s/.test(more)) break
      rest.push(more.trim())
    }
    if (value[0] === '|' || value[0] === '>') value = ''
    else if (value[0] === '"' || value[0] === "'") {
      try {
        return value[0] === '"' ? JSON.parse(value) : value.slice(1, -1).replaceAll("''", "'")
      } catch {
        return value
      }
    }
    return [value, ...rest].filter(Boolean).join(' ')
  }
  return ''
}

function frontmatter(skillFile) {
  const lines = (existsSync(skillFile) ? readFileSync(skillFile, 'utf8') : '').replaceAll('\r\n', '\n').split('\n')
  const end = lines[0] === '---' ? lines.indexOf('---', 1) : -1
  const head = end === -1 ? [] : lines.slice(1, end)
  return {
    description: scalar(head, 'description'),
    youType: scalar(head, 'disable-model-invocation').toLowerCase() === 'true',
  }
}

// Where each skill of `name` sits, by the three shapes a plugin takes in a bundle: a whole plugin (its skills folder
// and its manifest's), one of your own (its root is the skill), an outside plugin's skills flattened into its folder.
function skillsOf(pluginsFolder, name, plugin) {
  const folder = join(pluginsFolder, name)
  if (isWhole(plugin)) return [...skillFolders(folder)]
  if (!plugin.source) return [[name, folder]]
  return readdirSync(folder, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(folder, entry.name, 'SKILL.md')))
    .map(entry => [entry.name, join(folder, entry.name)])
}

// One card per skill of the plugins staged in `pluginsFolder`, sorted by skill name. `agents` is null for all four.
export function skillCards(pluginsFolder, plugins) {
  const cards = []
  for (const [plugin, entry] of Object.entries(plugins)) {
    for (const [skill, folder] of skillsOf(pluginsFolder, plugin, entry)) {
      cards.push({
        skill, plugin, ...frontmatter(join(folder, 'SKILL.md')),
        agents: entry.agents?.length < ALL_AGENTS ? entry.agents : null, whole: isWhole(entry),
      })
    }
  }
  return cards.sort((a, b) => (a.skill < b.skill ? -1 : a.skill > b.skill ? 1 : 0))
}

const listed = names => {
  const shown = names.map(id => APPS[id].name)
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`
}

function row(card) {
  const notes = []
  if (card.agents) notes.push(`${listed(card.agents)} only.`)
  if (card.whole) notes.push(`Claude Code and Codex list it as \`${card.plugin}:${card.skill}\`.`)
  const description = [card.description.split(/\s+/).filter(Boolean).join(' ').replaceAll('|', '/'), ...notes].filter(Boolean).join(' ')
  return `| \`${card.skill}\`${card.youType ? ' *(you type)*' : ''} | ${card.plugin} | ${description} |`
}

// The frame with its marker line replaced by the table.
export function renderWhichSkill(frame, cards) {
  if (!frame.split('\n').includes(MARKER)) throw new Error(`the which-skill frame has no ${MARKER} marker`)
  const table = ['| Skill | Plugin | What it is for |', '|---|---|---|', ...cards.map(row)].join('\n')
  return frame.split('\n').map(line => (line === MARKER ? table : line)).join('\n')
}
