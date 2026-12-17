# agent-setup: first release

The plugins were renamed author first after this release, and `onboard` became `affaan-m-onboard`; the README has today's names.

## Context

`ai-dotfiles` does too much. It is about 27,000 lines in two languages, split over two repos, and its update command is
long. You asked for a rebuild around your note: one repo, one default config, and every device the same.

After this plan, a new Mac or VM needs one line: `npx github:jasonsie/agent-setup`. When the default changes, run
`agent-setup update` on each device. The old repo stays as reference. On your Mac it keeps running what does not move
yet.

## The default config

```text
config/config.json     the agents: settings, MCP servers, plugins
config/dotfiles.json   the dotfiles that get installed, and where
config/rules.md        your rules, copied to each agent's rules file
dotfiles/              the dotfiles themselves: ghostty/config, herdr/config.toml
plugins/               your skills, one plugin each: house-style/, tutor/, onboard/
```

```json
{
  "settings": {
    "claude-code": {"model": "opus", "effortLevel": "high", "advisorModel": "opus"},
    "codex":       {"approval_policy": "on-request", "sandbox_mode": "workspace-write",
                    "model": "gpt-6-luna", "model_reasoning_effort": "xhigh"},
    "pi":          {"defaultProvider": "anthropic", "defaultModel": "claude-opus-5-5"},
    "antigravity": {"enableTerminalSandbox": true}
  },
  "mcp": {
    "context7": {"command": "npx", "args": ["-y", "@upstash/context7-mcp"]}
  },
  "plugins": {
    "house-style":       {},
    "tutor":             {"needs": ["house-style"]},
    "onboard":           {},
    "mattpocock-skills": {"source": "github:sieener/skill", "tag": "mattpocock-skills--v1.3.2-sieener.3",
                          "commit": "…", "accepted": {"skips-safety matt-setup-pre-commit/SKILL.md …": "says --no-verify is not the fix"}},
    "diagram-design":    {"source": "github:sieener/diagram-design", "tag": "diagram-design--v2.6.262-sieener.1",
                          "commit": "…", "accepted": {"hidden-text references/presets/blueprint.md …": "a preset's name and notes"}},
    "archify":           {"source": "github:sieener/archify", "tag": "archify--v3.3.5-sieener.2",
                          "commit": "…", "accepted": {"secrets-path explainer/sources.mjs …": "a list of secret file names it skips"}},
    "superpowers":       {"source": "github:sieener/superpowers", "tag": "superpowers--v7.1.0-sieener.1",
                          "agents": ["codex", "pi", "antigravity"], "commit": "…"},
    "agent-skills":      {"source": "github:sieener/agent-skills", "tag": "agent-skills--v0.6.19-sieener.3", "commit": "…"},
    "pattern-dev":       {"source": "github:sieener/pattern-dev", "tag": "pattern-dev--v1.0.0-sieener.1", "commit": "…"}
  }
}
```

- A plugin with no `source` is one of yours, in `plugins/<name>/`. Every change to it shows in a PR.
- For an outside plugin you write `source` and `tag`. `plugin approve` adds `commit` and the findings, and you type a
  reason for each. A tag can later be moved to other files; a commit cannot.
- `agents` limits a plugin to some agents; without it, all 4 get it. Codex and Pi share one skills folder, so they go
  together.
- The new tags above are the releases Task 6 makes.

`config/dotfiles.json` names each dotfile and the folder it goes to:

```json
{
  "ghostty": "~/.config/ghostty",
  "herdr":   "~/.config/herdr"
}
```

- Every file in `dotfiles/<name>/` is copied into that folder, as it is. Other files already in the folder stay.
- To add one, put its files in `dotfiles/<name>/` and add a line. Neovim, say: `"nvim": "~/.config/nvim"`.
- Your rules are not listed here: `config/rules.md` goes to every agent's rules file, wherever that agent keeps it.

## Skills per agent

| From | Skills |
|---|---|
| Your own: house-style, tutor, onboard | 3 |
| Matt Pocock, with your additions | 29 |
| archify and diagram-design | 3 |
| Addy Osmani | 26 |
| patterns.dev | 58 |
| superpowers: from agent-setup in Codex, Pi and Antigravity; synced from your account in Claude | 15 |
| **Every agent** | **134** |

Each description is loaded in every session. The patterns.dev skills name the files they are for in `paths`, and Claude
Code activates such a skill only when it works with matching files. The other agents probably list them always.

## How it works

```text
change config/, dotfiles/ or plugins/ ─► PR: tests + security scan ─► merge to main
                                                               │
                              GitHub builds the bundle: one file, about 8 MB,
                              holding the tool, the default config and every plugin
                                                               │
        ┌──────────────────────────────┬───────────────────────┤
  npx github:jasonsie/agent-setup  agent-setup update     carry agent-setup.tgz
  (first run)                      (later)                (no network)
        └──────────────────────────────┴───────────────────────┘
        check the plugins' checksums ─► show the changes ─► back up ─► write
```

A **checksum** is a fingerprint of a plugin's files. Change one byte and the checksum changes.

| Your note | Covered by | Task |
|---|---|---|
| Sync config across devices | Every device installs the same bundle | 7, 8 |
| Config file | `dotfiles.json` lists them: Ghostty and Herdr, copied as they are | 1, 3 |
| Agent related | Rules, settings, MCP servers and skills for Claude Code, Codex, Pi, Antigravity | 1, 3, 4 |
| Don't touch modules, offline install | Never installs an app or package; the bundle needs only Node and `tar` | 7 |
| `npx`, then update from the terminal | `npx` once, then `agent-setup update` | 7 |
| Plugins scanned first | Scan on approval and on every PR; devices refuse any other copy | 5, 6, 7 |
| Default config in the repo | `config/`, `dotfiles/` and `plugins/`, filled from `my-config` and this Mac | 1 |

## Security check, step by step

The path of an outside plugin, from your edit to a device:

```text
1. You set its source and tag in config.json.
2. On your Mac: node bin/agent-setup.js plugin approve <name>
   ├─ finds the commit the tag points to
   ├─ downloads that commit; install scripts do not run
   ├─ keeps only the skill folders and licences; refuses a link, or a skill name already taken
   ├─ scans every file kept, with the 8 rules in Task 5
   ├─ prints the findings, the text changes since the last approval, and GitHub's compare link
   └─ writes the commit, the checksum of the files kept, and the findings into config.json
3. You read them, and type a reason for each finding, or drop the plugin.
4. PR → CI runs plugin check
   ├─ the tag must still point to the commit
   ├─ downloads at the commit, and scans every plugin again, yours too
   ├─ an outside plugin's files must still have the checksum that approve wrote
   └─ a finding with no reason, or a reason whose finding is gone, fails it: the PR cannot merge
5. Merge → CI builds the bundle
   ├─ downloads at the commit; files without the checksum that approve wrote stop the build
   └─ records each plugin's checksum in the bundle
6. Device: first run or update
   └─ each plugin's files must match those checksums, or nothing is written
```

Your own plugins skip steps 1 to 3: step 4 scans them in every PR.

The scan finds patterns, not intent: harmful instructions in plain words pass it. Your reading of the text changes in
step 3 is the check for those.

## What ships

| Plugin | From | Skills | Named | Agents |
|---|---|---|---|---|
| `house-style`, `tutor`, `onboard` | this repo, one plugin each | 1 each | as now | all 4 |
| `mattpocock-skills` | `github:sieener/skill` | 29 | `matt-…` | all 4 |
| `diagram-design` | `github:sieener/diagram-design` | 1 | as now | all 4 |
| `archify` | `github:sieener/archify` | 2 | as now | all 4 |
| `superpowers` | `github:sieener/superpowers` | 15 | `obra-…` | Codex, Pi, Antigravity |
| `agent-skills` | `github:sieener/agent-skills` | 26 | `addy-…` | all 4 |
| `pattern-dev` | `github:sieener/pattern-dev`, a fork of `PatternsDev/skills` | 58 | `js-…`, `react-…`, `vue-…` | all 4 |

This release carries skills only. Not carried yet: agent-skills' 10 commands and 5 reviewer agents, and superpowers'
session-start hook outside Claude.

Installed by hand for now: zkfy, web-clipper and daily-log.

Some things wait on the old install until it can carry hooks and commands:
- **Your skills that call old features:** `learn`, `herdr`, `portable-plugin` and `collect-docs`.
- **The 7 hook and command features**, such as `worktree-guard` and `small-commits`.

## What you type

| Where | Command | What it does |
|---|---|---|
| New device | `npx github:jasonsie/agent-setup` | Sets it up and installs the `agent-setup` command |
| Any device | `agent-setup update` | Gets the newest bundle and applies it; `update 1.41.0` goes back to that one |
| | `agent-setup check` | Lists what differs from the default; writes nothing |
| | `agent-setup` | Puts the installed default back, no network needed |
| | `agent-setup remove` | Takes off what it added and gives back your earlier files |
| In the repo | `node bin/agent-setup.js plugin approve <name>` | Scans a plugin and records it in `config.json`; an outside one is first fetched at its tag |
| | `node bin/agent-setup.js plugin check` | Runs the check every PR runs |

A run asks for Enter before it replaces a file it did not write, or removes anything. With no terminal attached, it
goes on.

## Choices I made: say if one is wrong

1. **Neovim stays out.** Your `nvim-config` repo is private and `agent-setup` will be public. Adding it later is one
   folder and one line in `dotfiles.json`.
2. **Devices download a bundle, not the plugins' repos.** The repos are over 90 MB per new device; the bundle is about
   8 MB.
3. **Skills are links to one copy on the device.** Rules, settings and app files are real files.
4. **The scan flags HTML comments in Markdown files, outside code.** GitHub hides them, but the agent reads them.
   Today it flags the headers of 3 diagram-design presets: a name, dates and notes.
5. **The pattern-dev fork gets a LICENSE file:** MIT, credited to patterns.dev, as each skill's header already says.
   Upstream has none.
6. **Not on npm yet.** The `github:` address needs no npm account, but the first run needs `git`. Never type the bare
   `npx agent-setup`: nobody owns that name on npm, so anyone could claim it.
7. **`remove` is my addition.** It is the way back if the switch on your Mac goes wrong.

The Herdr lines I flagged earlier are layout settings, not secrets.

# For the agents building it

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One repo whose merged default config reaches every device with one command, online or offline.

**Architecture:** `plan()` compares the default with the device and returns a list of changes. `apply()` makes them,
or puts everything back. CI turns each merge into a bundle, and devices only ever run a bundle.

**Tech stack:** Node 20+, ES modules, `node:test`, no npm dependencies. `smol-toml` 1.9.1 is committed unmodified.

**Spec:** the sections above, with the picks as listed unless the owner changed them. Old code to read:
`ai_dotfiles/lib/installer/` and its tests.

**Who does what:** after Task 1, subagents on a cheaper model do Tasks 2, 3 and 5 in parallel. The main session reviews
each one and does Tasks 4 and 6 to 10.

**First:** delete `/tmp/x`, a list of 58 skill names that a read-only research subagent wrote by mistake.

## Global constraints

- macOS and Linux. Windows gets one line saying to use WSL, and nothing is written.
- `check` writes nothing. A second run right after a first plans nothing.
- Never write through a link. Touch only paths the default names. Never open the Claude desktop app's config.
- Back up whatever is replaced or removed and was not ours, under `~/.local/state/agent-setup/backups/<time>/`.
- When one thing cannot be done, name it and skip it, go on with the rest, and exit with code 1.
- No secret, and no `/Users/<name>` or `/opt/homebrew` path, in any tracked file.
- Commits stay under 300 lines, as `type(scope): outcome` with `Why:`, `Scope:` and `Verified:` trailers.

## Review focus

Ordered by what is likely to bite first. Each has its test in the task named.

1. An agent saves its settings while the run waits for Enter: the run stops and nothing is lost (Task 3).
2. A settings file holds comments or broken JSON: it is left byte for byte and named, and the rest is done (Task 4).
3. `~/.claude/skills` is itself a link, say to a dotfiles repo: nothing is written through it (Task 3).
4. The download is cut short: the device keeps the version it had (Task 7).
5. A folder with a skill's name is already there: the run asks, backs it up, and `remove` brings it back (Task 3).

## Facts checked on 2026-12-16

- All four agents read linked skill folders. Claude Code and Codex say so in their docs, Pi 1.7.0 in its source, and
  Antigravity passed an earlier test (`ai_dotfiles` commit `c7f2faf5`).
- Today's 3 outside plugins bring 32 skills and no commands or personas. superpowers brings 15, agent-skills 26 and
  patterns.dev 58; with your 3, that is 134. After the prefixes, no two share a name.
- Claude Code runs superpowers 7.1.0, synced from your account. Your fork is at 7.0.2-sieener.2. Both have the same 15
  skills.
- agent-skills wires no hooks; its 10 commands and 5 agents are not carried. 5 of its skills mention its commands:
  `accessibility-engineering`, `constraint-driven-development`, `doubt-driven-development`,
  `planning-and-task-breakdown` and `spec-driven-development`.
- The Matt fork ships 29 skills. 27 have the same name upstream; `spec-review` and `setup-agent-skills` are upstream's
  `code-review` and `setup-matt-pocock-skills`, renamed.
- `PatternsDev/skills` has no tags and no LICENSE file; each of its 58 skills says MIT in its header. They sit in
  `javascript/` (29), `react/` (18) and `vue/` (11).
- Scripts with the run bit, which must keep it: 14 in 5 superpowers skills (`brainstorming`, `executing-plans`,
  `subagent-driven-development`, `systematic-debugging`, `writing-skills`), and 2 in agent-skills (`idea-refine`,
  `accessibility-engineering`). patterns.dev has none.
- The old names are cited:
  - In the old repo: `ship-pr`, `open-pr` with `open_pr.py`, `approve`, herdr-title's `labels.json` and tests,
    `which-skill` with `PHASE-BOUNDARIES.md`, `docs/how-it-works.md` and `AGENTS.md`.
  - In zkfy: `skills/note-update/SKILL.md:244`.
  - Here: `house-style` cites `to-spec`, and `tutor` cites `teach`. `rules.md` cites only `house-style`.
- The three new suites add about 0.65 MB to the bundle, compressed.
- `tutor` needs `house-style`. `house-style` and `onboard` need no other skill. `rules.md` names `house-style`.
  tutor also uses zkfy's `query` skill and the daily-log plugin when they are installed, and works without them.
- This Mac holds every value in the default above, and context7 is set up in all 4 agents. The switch changes neither.
- Claude Code's settings reference: both `skip…Prompt` keys at `false` mean unset; `advisorModel` unset turns the
  advisor off, so it stays listed. Antigravity's `enableTerminalSandbox` defaults to `false`.
- All 4 agents can install a full plugin from a local folder (Claude marketplace from a folder, Codex
  `source_type = "local"`, `pi install <folder>`, `agy plugin install <folder>`). That is the later route for zkfy,
  web-clipper and daily-log.
- None of the 990 files in today's 35 skills is a compiled program. 4 are scripts with the run bit set, which the text
  rules read.
- All 4 HTML comments in today's 35 `SKILL.md` files sit inside code blocks. Outside code, in any Markdown file, there
  are 3: the headers of diagram-design's `blueprint`, `graphite` and `mono-print` presets.
- Tag downloads: 0.3 MB (`sieener/skill`), 24.8 MB (`diagram-design`), 64.8 MB (`archify`).
- `npm` before 11 can run a repo's `prepare` script while packing it. Only `plugin approve` and CI pack repos.
- `onboard` runs `python3 facts.py` when an agent uses it. The tool itself needs only Node.

## Files

```text
bin/agent-setup.js    reads the words typed
src/config.js         loads and checks the default       src/apps.js      where each agent reads things
src/files.js          safe read, write, link, checksum   src/settings.js  edits one settings file's text
src/plan.js           default + device → changes         src/agents.js    the settings and MCP part of the plan
src/apply.js          does the changes or undoes them    src/install.js   this tool's own copy on the device
src/bundle.js         builds, downloads, verifies        src/scan.js      the security scan
src/approve.js        plugin approve, plugin check       vendor/smol-toml/
config/               config.json, dotfiles.json, rules.md
dotfiles/             the dotfiles, one folder each
plugins/              house-style/, tutor/, onboard/; outside plugins are fetched by approve and CI, git-ignored
```

### Task 1: Repo and default config

**Files:** `package.json`, `.gitignore`, `.gitattributes`, `LICENSE`, `config/**`, `dotfiles/**`, `plugins/house-style/**`,
`plugins/tutor/**`, `plugins/onboard/**`, `src/config.js`, `src/apps.js`, `test/repo.test.js`,
`.github/workflows/ci.yml` (tests only for now)

**Produces:**

```js
loadDefault(root)  // → { settings: {agentId: {key: value}}, mcp: {name: {command, args}}, rules: Buffer,
                   //     dotfiles: {name: {to, files: [{path, data, mode}]}},
                   //     plugins: {name: {needs: [name], agents: [agentId], source?, tag?, commit?,
                   //                      accepted: {id: reason}}} }
                   // agents defaults to all 4. Throws ConfigError, one line, for an unknown agent or field,
                   // a source without a tag, a need that is not in the default, codex without pi (or pi without
                   // codex) in agents, or dotfiles.json and dotfiles/ out of step
APPS               // {id: {name, command, skills, rules, rulesOverride?, settings: {path, format},
                   //       mcp: {path, format, key, viaCommand?}, folder?: {variable, path}}}, paths from home
```

- [ ] `git init`. Copy this plan to `docs/plans/first-release.md`, keeping only what gets built: drop "Since the last
      draft", "Settings: what changes" and the picks. Mark `vendor/**` as `linguist-generated`.
- [ ] Write `config/config.json` and `config/dotfiles.json` as shown above. Leave out `commit` and `accepted`: Task 6
      adds them. Copy, unchanged:
      - `rules.md` from `my-config` into `config/`
      - `~/.config/ghostty/config` into `dotfiles/ghostty/`, and `~/.config/herdr/config.toml` into `dotfiles/herdr/`
      - `house-style`, `tutor` and `onboard` from `ai_dotfiles/skills/` into `plugins/`, with `onboard` in its own commit
- [ ] `APPS`: the four agents, with paths taken from `ai_dotfiles/lib/installer/apps/*.json`. `viaCommand` is true for
      Claude Code only, since a running Claude Code rewrites `~/.claude.json` itself.
- [ ] Write the tests and see them fail. Write `loadDefault` and see them pass:

| Test | Expect |
|---|---|
| the real default loads | 4 agents; Codex sets `approval_policy: on-request` and `sandbox_mode: workspace-write`; Claude Code's `model` is `opus`; `context7` runs `npx -y @upstash/context7-mcp`; superpowers' `agents` has no `claude-code` |
| an unknown agent or field | `ConfigError` naming it |
| `tutor` on, `house-style` taken out | `ConfigError`: tutor needs house-style |
| `agents: ["codex"]` | `ConfigError`: Codex and Pi share a skills folder |
| a folder in `dotfiles/` with no line in `dotfiles.json`, a line with no folder, or a target outside `~` | `ConfigError` naming it |
| each skill that `rules.md` names, as in "the `house-style` skill" | is a skill in the default |
| each of your plugins | its `SKILL.md` has a `name` equal to its folder |
| every tracked file outside `vendor/` | no `/Users/<name>`, `/opt/homebrew`, `sk-ant-`, `ghp_`, `github_pat_`, `AKIA`, `xox?-` or private key block |

- [ ] In a second commit, edit the two lines of `plugins/house-style/SKILL.md` that name `ai-dotfiles`. The global
      layer is now `plugins/house-style/` in the agent-setup repo. A captured style reaches the devices after the
      merge and `agent-setup update`, not the moment it is written.

### Task 2: Edit settings text, key by key

**Files:** `src/settings.js`, `vendor/smol-toml/` (its ES module files, `LICENSE`, `package.json`), `test/settings.test.js`

**Produces:**

```js
readKeys(text, format)         // → object; throws Unreadable with a one-line reason
editKeys(text, format, edits)  // edits: [{at: ['mcp_servers', 'context7'], value}] or [{at, remove: true}] → new text
holds(live, wanted)            // live has every field of wanted with an equal value; extra fields are fine
```

Port `toml_section`, `upsert_toml` and `without_table` from `settings_file.py`, and `holds` from `settings.py`. After a
TOML edit, parse the result. It must equal the parsed original with the same edits, or `editKeys` throws.

- [ ] Write the tests and see them fail. Implement and see them pass:

| Test | Expect |
|---|---|
| set `sandbox_mode` where `[tui]` follows | the line lands before `[tui]`; every other line and comment is unchanged |
| set, then remove, the table `mcp_servers.context7` | the text is the original again |
| `model = "x"` inside a `"""` string, then set `model` | the string is untouched, or it throws; never changed |
| replace a TOML value that spans lines | throws `Unreadable` naming the key |
| set a nested JSON key | other keys and their order stay; 2-space indent |
| JSON with `//` comments, or not an object | throws `Unreadable` |
| `holds({type:'stdio',command:'npx'}, {command:'npx'})`, `holds(1, true)` | true, false |

### Task 3: Place files and skills, or put everything back

**Files:** `src/files.js`, `src/plan.js`, `src/apply.js`, `test/helpers.js`, `test/place.test.js`

**Produces:**

```js
plan({ wanted, root, home, state, env })   // → { changes, left: [{path, why}], warnings, next }; wanted null = remove all
apply(changes, { home, backups, run })     // throws after undoing everything it did
// change: { do: 'write'|'link'|'remove'|'run', path, why, asks, seen, data?, mode?, target?, restore?, argv?, undo? }
// state, ~/.local/state/agent-setup/state.json, mode 0600:
//   { version, files: {path: {wrote, backup?}}, links: {path: {target, backup?}}, settings: {}, mcp: {} }
treeChecksum(folder)                       // 'sha256-tree:…' of paths, contents and run bits
```

`rules.md` goes to each agent's rules file. Each file in `dotfiles/<name>/` goes into the folder `dotfiles.json` names
for it. Each skill becomes a link to its folder in the installed copy, in the skills folder of each agent the plugin
names. For a plugin with `SKILL.md` at its root, the link points to `current/plugins/<plugin>`. Otherwise it points to
`current/plugins/<plugin>/<skill>`. `seen` is what the plan found at the path, and `apply` checks it again just before
writing. `treeChecksum` skips `.DS_Store` and `__pycache__`, which running a skill can create.

- [ ] Write the tests over a temporary home whose name holds a space, and see them fail. Implement and see them pass:

| Test | Expect |
|---|---|
| empty home | 4 rules files, the dotfiles, links in 3 skill folders; nothing asks |
| a plugin limited to Codex, Pi and Antigravity | its links are in `~/.agents/skills` and `~/.gemini/config/skills`, none in `~/.claude/skills` |
| plan again after apply | `changes` is `[]` |
| a rules file we did not write | asks; the backup holds the old bytes |
| the same bytes already there | no change, and not in `state`, so `remove` leaves it |
| our file edited on the device | asks; the backup holds the edit |
| a skill or dotfile leaves the default | gone, or the earlier file is back from its backup |
| a folder where a skill link goes | asks; the folder moves to the backup; `wanted: null` brings it back |
| `~/.claude/skills` is a link | in `left`; its target is unchanged; the other agents are done |
| a file changes between plan and apply | throws `changed since the plan`; everything as before |
| the third write fails | the first two are undone; `state` is unchanged |

### Task 4: Settings and MCP servers

**Files:** `src/agents.js`, `src/plan.js`, `test/agents.test.js`. **Uses:** Tasks 1, 2 and 3.

**Produces:** `planAgents({ wanted, home, state, env })`, which returns the same shape as `plan`, its caller.

Every key in `settings` is set on every run, so a change made on a device is put back. A key not listed stays as the
device has it. Each file is written once, with its settings and servers together, and a new file gets mode 0600. These
changes never ask; the file is backed up first.

- [ ] Write the tests with a fake `claude` on PATH, and see them fail. Implement and see them pass:

| Test | Expect |
|---|---|
| Codex has `approval_policy = "never"`, another `model`, and a `[tui]` table | both keys take the default's values; `[tui]` stays |
| no agent installed | all 4 settings files and all 4 server entries are written |
| `claude` is on PATH | it gets `mcp add -s user context7 -- npx -y @upstash/context7-mcp`; we do not write `~/.claude.json` |
| a `context7` with other arguments, not ours | left as it is, with a warning; exit code stays 0 |
| a key or server leaves the default | the device's earlier value is back; one changed since is left |
| a settings file with comments | unchanged byte for byte, in `left`; the other 3 agents are done |
| `CODEX_HOME` points elsewhere, or `AGENTS.override.md` has content | a warning naming it |

### Task 5: Security scan and plugin approval

**Files:** `src/scan.js`, `src/approve.js`, `test/scan.test.js`, `test/approve.test.js`

**Produces:**

```js
scan(folder)                 // → [{id, rule, where: 'file:line', text}]; id = rule + file + hash of the line
approve({ root, name })      // writes commit and accepted into the plugin's entry in config.json
checkAll({ root })           // → [{plugin, why}]; empty when every plugin passes
```

| Rule | Finds |
|---|---|
| `hidden-text` | invisible characters (except the joiner inside an emoji), and an HTML comment in a Markdown file, outside fenced and inline code |
| `install-script` | a `package.json` with `preinstall`, `install` or `postinstall` |
| `download-run` | a download, or decoded text, run by a shell |
| `secrets-path` | `.ssh/`, `.aws/credentials`, `.netrc`, `.npmrc`, `.gnupg`, the keychain |
| `sends-data` | `curl` with data or a file to upload, `nc -` |
| `deletes-home` | `rm -r` on `/`, `~` or `$HOME` |
| `skips-safety` | `--dangerously…`, `--no-verify`, `bypassPermissions`, `--yolo` |
| `binary-program` | a compiled program: an ELF, Mach-O or PE file |

Port `INVISIBLE`, `in_emoji` and `PATTERNS` from `security.py` for `hidden-text` and `download-run`.

For an outside plugin, `approve` first finds the commit the tag points to, with `git ls-remote`. Then it downloads
GitHub's archive of that commit and unpacks it with `tar`, which runs nothing. It keeps only the skill folders (found as
`skill_folders` in `adapt.py` finds them) and the licence files, with their run bits. It refuses a link, or a skill
name already taken. It prints the findings, the text changes since the approved commit, and GitHub's compare link.
Then it writes `commit`, `checksum` (that of the files it kept) and `accepted` into the plugin's entry in `config.json`,
and changes no other line. A finding still there keeps its reason; a new one gets an empty reason. For one of your
plugins it writes only `accepted`, and only for a finding.

`checkAll` runs in CI on every PR. It fetches each outside plugin at its commit and scans every plugin. It fails on any
of these:
- a tag that no longer points to its commit
- an outside plugin with no commit
- an outside plugin with no checksum, or whose files at its commit have another one
- a finding with no reason
- an accepted finding that no longer exists

- [ ] Write the tests and see them fail. Implement and see them pass. The tests cover:
      - Each rule, with one hit and one near miss. An HTML comment in fenced or inline code is a near miss.
      - An id that survives a moved line, and changes when the text changes.
      - `checkAll` failing on a moved tag, on an empty reason, and on an accepted finding that is gone.
      - `approve` leaving every other line of `config.json` as it was.

### Task 6: Prepare the forks, then approve every plugin

A rename changes the skill's folder, the `name` in its `SKILL.md`, and every mention of it in the fork: other skills,
commands, manifests, docs, tests and session-start text. Each fork then follows its own release steps, those of the
`portable-plugin` skill, and its own tests must pass.

- [ ] **Ask the owner** before pushing to any fork or creating one.
- [ ] `sieener/skill`: prefix all 29 shipped skills with `matt-`. Release `mattpocock-skills--v1.3.2-sieener.3`.
- [ ] `sieener/agent-skills`: prefix its 26 skills with `addy-`. Its 10 commands are not carried, and each only calls
      one skill. So in the 5 skills that mention a command, such as `/spec`, name the `addy-…` skill it calls instead.
      Release `agent-skills--v0.6.19-sieener.3`.
- [ ] `sieener/superpowers`: merge upstream 7.1.0, then prefix its 15 skills with `obra-`. A mention such as
      `superpowers:writing-plans` becomes `obra-writing-plans`. Release `superpowers--v7.1.0-sieener.1`.
- [ ] Fork `PatternsDev/skills` as `sieener/pattern-dev`. Prefix each skill with its folder's framework (`js-`,
      `react-` or `vue-`) unless its name starts with it. Add a LICENSE (MIT, credited to patterns.dev) and drop the
      `.DS_Store` files. Tag `pattern-dev--v1.0.0-sieener.1`.
- [ ] Check each fork: no old name is left in backticks, after a `/`, after `name:` or after `superpowers:`.
- [ ] In this repo, `to-spec` becomes `matt-to-spec` in `plugins/house-style/SKILL.md`, and `teach` becomes
      `matt-teach` in `plugins/tutor/SKILL.md`.
- [ ] Run `plugin approve` for all 9 plugins.
- [ ] **Ask the owner** to accept the findings. A finding's id holds its file's path, so a renamed skill's findings come
      back with no reason, and the owner types each reason again. These 5 are known from today's plugins; the 3 new
      ones add their own:

| Plugin | Where | Rule | What it is |
|---|---|---|---|
| `archify` | `explainer/sources.mjs:14` | `secrets-path` | a list of secret file names; confirm it skips them |
| `mattpocock-skills` | `matt-setup-pre-commit/SKILL.md:86` | `skips-safety` | says `--no-verify` is *not* the fix |
| `diagram-design` | `references/presets/{blueprint,graphite,mono-print}.md:1` | `hidden-text` | a preset's name, dates and notes |

### Task 7: The bundle and the command

**Files:** `src/bundle.js`, `src/install.js`, `bin/agent-setup.js`, `test/cli.test.js`. **Uses:** all earlier tasks.

**Produces:**

```js
build({ root, version, out })           // fetches each outside plugin at its commit; out: agent-setup.tgz, everything
                                        // under package/; package/build.json holds the version and the checksum
                                        // of each plugin bundled
alteredPlugins(root, build)             // names whose folder is missing or differs from build.json
fetchBundle({ repository, version })    // → the unpacked folder; repository from package.json, so a fork works as is
installSelf({ root, home, version })    // → { undo(), done() }
```

A run goes in this order:

1. Get a bundle when needed. `update` always downloads one with
   `npm pack <release URL> --prefer-online --ignore-scripts`, runs it with the same words, marked as fetched, and stops.
   A bare run and `check` do the same from a copy with no `build.json`, such as a git checkout or the `npx github:`
   copy. They also do it from a copy whose plugins are missing or altered, except that `check` on an installed copy
   reports it instead. A fetched run never downloads again: if its plugins are still altered, that is an error.
   `remove` needs no bundle. `plugin` and `build` always work on the folder they run from.
2. Plan and print. `check` stops here, and exits 1 when there is anything to do.
3. Ask for Enter when a change asks and there is a terminal.
4. Copy itself to `~/.local/share/agent-setup/<version>-<time>/`, then switch the link `current` to it in one rename.
   `~/.local/bin/agent-setup` points at `current/bin/agent-setup.js`.
5. Apply and save the state, then delete the older copy. On failure, switch `current` back.

The release URLs are `releases/latest/download/agent-setup.tgz` and `releases/download/v<version>/agent-setup.tgz`. In
tests, `AGENT_SETUP_BUNDLE=<file>` stands in for them.

- [ ] Write the tests, running the real command with a temporary `HOME`, and see them fail. Implement and see them pass:

| Test | Expect |
|---|---|
| first run from a git copy | downloads the bundle and sets up; then `agent-setup` prints `nothing to do`, exit 0 |
| an unpacked bundle, no `npm` on PATH | the same result, with no download |
| a plugin script with its run bit set | still has it on the device |
| `update` to a bundle with other rules | rules files updated; one version folder left |
| `update` with a cut-off file | exit 1; `current` is the old copy and `agent-setup check` still exits 0 |
| a bundle with one plugin file changed | exit 1 naming the plugin; nothing written |
| `plugin check` in a git checkout | runs there; no release bundle is downloaded |
| `check` on a changed device | exit 1; every file in `HOME` unchanged |
| `remove` | `HOME` as it was before, plus the backups |
| `~/.local/bin` not on PATH | prints the line to add |

### Task 8: Publish

**Files:** `.github/workflows/ci.yml`, `README.md`, `AGENTS.md`, `THIRD-PARTY-NOTICES.md`

- [ ] CI on every PR: the tests on Ubuntu and macOS with Node 24, plus one Ubuntu run on Node 20, and `plugin check`.
- [ ] CI on `main` runs one at a time, with `contents: write`, and only after those pass. It runs
      `build 1.<run number>.0`, then `gh release create v1.<run number>.0 agent-setup.tgz --target $GITHUB_SHA
      --generate-notes`.
- [ ] CI after the release, on clean Ubuntu: run `npx -y github:jasonsie/agent-setup`, then check that
      `agent-setup check` exits 0. Then run the same bundle in a fresh `HOME` inside `sudo unshare -n`, where there is
      no network.
- [ ] Write the README:
      - install, update and offline use
      - how to change the default, and that a listed setting is put back on every run
      - how to add a dotfile
      - how to add one of your skills, and how to approve an outside plugin
      - the prefixes, and what each suite is for
      - what the scan cannot catch: harmful instructions in plain words
      - that `onboard` needs `python3`
      - how to install zkfy, web-clipper and daily-log by hand
- [ ] Write the notices: archify (Apache-2.0), mattpocock-skills, diagram-design, superpowers, agent-skills and
      patterns.dev (MIT), `onboard` (MIT), smol-toml (BSD-3-Clause).
- [ ] **Ask the owner.** Then create `jasonsie/agent-setup` as a public repo, push, and watch the first release pass.

### Task 9: The old repo: new names and a pointer

The old install keeps running 11 features on this Mac, and some cite Matt's skills by their old names. Cloud sessions
keep `my-config` main, which pins the old installer at 0.1.6 and Matt's skills under their old names. So each change
keeps the old name working too.

- [ ] **Ask the owner.** Then open one PR on `ai-dotfiles`:
      - `ship-pr`, `open-pr` (with the docstring in `open_pr.py`) and `approve` cite "the `matt-pr` skill (`pr` in an
        install without agent-setup)".
      - `features/herdr-title/labels.json` adds the new names of Matt's skills and keeps the old ones. A test checks
        that `/grilling` and `/matt-grilling` both get the label `grill`.
      - `which-skill`, its `PHASE-BOUNDARIES.md`, `docs/how-it-works.md` and `AGENTS.md` use the new names, with one
        line on the old ones.
      - The README says the default config and these plugins moved to `agent-setup`.
- [ ] After the merge, release `v0.1.7` by the repo's own steps.
- [ ] Close PR #354, the rename plan, with a link to the new repo.

### Task 10: Switch this Mac

- [ ] **Ask the owner,** showing the new tool's `check` and the old installer's `check`.
- [ ] In `my-config`, make a local branch `features-only` with:
      - `installer.version` set to `0.1.7`.
      - `plugins: []`, no `mcp`, empty `apps` blocks, and no `rules.md`.
      - `features` cut to `statusline`, `small-commits`, `worktree-guard`, `git`, `herdr-title`, `upstream-docs`,
        `web-teardown`, `learn`, `herdr`, `portable-plugin` and `collect-docs`.

      Do not push it: cloud sessions still read `main`.
- [ ] Run the old installer there with `npx github:jasonsie/ai-dotfiles#v0.1.7`. It takes off its 35 skills, so the
      new tool does not run into them, and it leaves the rules files in place.
- [ ] Run `npx github:jasonsie/agent-setup`. Expect 119 skills linked in `~/.claude/skills` and 134 in each of the
      other two skills folders. Expect no change to rules, settings, MCP servers, Ghostty or Herdr.
- [ ] Verify:
      - `agent-setup check` exits 0.
      - `ai-dotfiles commit check` still runs.
      - Each of the four agents lists `house-style`, `matt-tdd`, `addy-tdd-workflow`, `vue-components` and, from the
        old install, `learn`.
      - Codex, Pi and Antigravity list `obra-brainstorming`; Claude still lists `superpowers:brainstorming`.
      - `/matt-grilling` in a Herdr pane shows the label `grill`.
- [ ] Restart open sessions.

Way back: run `agent-setup remove`, then `git switch main` in `my-config`, then run the old installer at `v0.1.6`.

## How we know it works

- `node --test` and `node bin/agent-setup.js plugin check` pass, both locally and in CI.
- A clean Linux machine goes from nothing to `nothing to do`, once online and once with no network (Task 8).
- This Mac passes the checks of Task 10.
- The daily path: change a line in `config/rules.md`, merge, run `agent-setup update`, and see it in all 4 rules files.
- You run the one line on a real VM.

## Not in this release

- **What stays on the old install.** That is 11 items:
  - the 7 hook and command features
  - `learn`, `herdr`, `portable-plugin` and `collect-docs`

  They move once plugins can carry hooks and commands. Then `ai-dotfiles`, `my-config` and the cloud setup can go. Until
  then:
  - VMs have none of the 11.
  - `which-skill` on your Mac knows Matt's skills, by their new names, but not Addy's, obra's or the patterns.dev
    ones.
- **Plugin parts other than skills:** agent-skills' 10 commands and 5 reviewer agents, and superpowers' session-start
  hook outside Claude.
- **zkfy, web-clipper and daily-log.** Later, agent-setup installs them through each agent's own plugin system, from a
  local folder in its bundle, once each agent's handling of local plugins is tested. Their Python, Playwright, Node and
  vault setup stay by hand.
- **Not supported yet:** npm, Neovim, Gemini CLI and Copilot CLI. `my-config` names neither of those two CLIs.
