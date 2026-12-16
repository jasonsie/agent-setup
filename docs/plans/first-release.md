# agent-setup: first release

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
   └─ writes the commit and the findings into config.json
3. You read them, and type a reason for each finding, or drop the plugin.
4. PR → CI runs plugin check
   ├─ the tag must still point to the commit
   ├─ downloads at the commit, and scans every plugin again, yours too
   └─ a finding with no reason, or a reason whose finding is gone, fails it: the PR cannot merge
5. Merge → CI builds the bundle
   └─ downloads at the commit, and records each plugin's checksum in the bundle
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

