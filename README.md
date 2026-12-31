# agent-setup

One default setup for coding agents, the same on every Mac or Linux device. It sets up Claude Code, Codex, Pi and Antigravity: rules, settings, MCP servers and skills. It also copies a few dotfiles, such as Ghostty and Herdr.

It never installs an app or a package. A device needs Node 20 or later, `tar`, and for the first run `git`. Installing from the network and `update` also need `npm`, which some Linux packages leave out of Node. Windows: use WSL.

## Install

On a new device:

```sh
npx github:jasonsie/agent-setup
```

This downloads the newest release (a **bundle**: one file holding the tool, the default and every plugin), checks it, applies it, and installs the `agent-setup` command in `~/.local/bin`. If that folder is not on your `PATH`, the run prints the line to add.

Type the full address. Nobody owns the name `agent-setup` on npm, so the bare `npx agent-setup` could run anyone's package.

## Update

```sh
agent-setup update          # newest release, then apply
agent-setup update 1.41.0   # that release instead
agent-setup check           # list what differs from the default; writes nothing
agent-setup                 # put the installed default back; needs no network
agent-setup remove          # take off what it added and give back your earlier files
```

`check` exits 0 when the device matches the default, and 1 when it does not.

A run asks for Enter before it replaces a file it did not write, or removes anything. With no terminal attached, it goes on. Whatever it replaces is first copied to `~/.local/state/agent-setup/backups/<time>/`. When one thing cannot be done, it names the thing, skips it, does the rest and exits 1.

## Offline

A device with no network needs the bundle, `agent-setup.tgz`, from the release page. Carry it over, then:

```sh
tar -xzf agent-setup.tgz
node package/bin/agent-setup.js
```

This applies the same default and installs the command. Nothing is downloaded, and `npm` is not needed.

## Change the default

The default lives in this repo:

```text
config/config.json     settings, MCP servers, plugins
config/dotfiles.json   which dotfiles go where
config/rules.md        your rules, copied to each agent's rules file
dotfiles/              the dotfiles themselves
plugins/               your own skills, one folder per plugin
```

Edit a file, open a PR, merge. CI builds a new bundle and releases it. Each device gets it at its next `agent-setup update`.

A setting listed in `config.json` is put back on every run. If you pick another model with `/model` on one device, the next run undoes it. To change a model, change it in `config.json`. A setting that is not listed stays as each device has it.

An allow list (`permissions.allow` for Claude Code and Antigravity) means "at least these": the rules the device added stay, and when a rule leaves the default only the copy this tool added goes. A plugin set to `true` under `enabledPlugins` that Claude Code lacks is installed with Claude's own command, `claude plugin install`, and uninstalled again when it leaves the default or on `remove`; a plugin the device already had is never touched. Without `claude` on the device, only the setting is written, and the output names each pending plugin; `remove` without it names the `claude plugin uninstall` command to run by hand, and finishes. Claude's uninstall also drops the plugin's `enabledPlugins` entry, so a device's own `false` entry for a plugin agent-setup installed is gone after `remove`.

## Add a dotfile

Put its files in `dotfiles/<name>/` and add one line to `config/dotfiles.json`, with the folder they go to:

```json
{
  "nvim": "~/.config/nvim"
}
```

Every file in `dotfiles/<name>/` is copied into that folder as it is. Other files already in the folder stay.

## Add a skill of your own

Make a folder `plugins/<name>/` that holds a `SKILL.md` and any files it uses, and list it in `config.json`:

```json
"plugins": { "my-skill": {} }
```

A plugin that needs another says so: `{"needs": ["house-style"]}`. To give a plugin to some agents only, add `"agents": ["codex", "pi", "antigravity"]`. Codex and Pi share one skills folder, so they go together. Without `agents`, all four get it.

Every change to your own plugins shows in the PR, and CI scans them.

## Approve an outside plugin

An outside plugin comes from another repo, at a tag. The device never trusts the tag alone: a tag can later be moved to other files, but a commit cannot.

1. In `config.json`, set its `source` and `tag`:

   ```json
   "cathrynlavery-diagram-design": {"source": "github:sieener/cathrynlavery-diagram-design", "tag": "cathrynlavery-diagram-design--v2.6.262-sieener.3"}
   ```

2. Run `node bin/agent-setup.js plugin approve <name>`. It finds the commit the tag points to and downloads that commit; install scripts do not run. It keeps only the skill folders and licences, and refuses a link or a skill name already taken. A plugin marked `"install": "plugin"` is kept whole instead: every file, scanned, and in the checksum. Its manifest must list only itself at `"./"`, other agents' marketplace files are refused, and its `package.json` may not fetch or run anything. It scans every file kept, prints the findings and the text changes since the last approval, with GitHub's compare link, and writes the commit and the findings into `config.json`.
3. Read the findings and the changes. Under `accepted`, type the reason for each finding, or drop the plugin. Only you write these reasons: a reason says you read the finding and chose to live with it.
4. Open the PR. CI runs `node bin/agent-setup.js plugin check`. It fails if the tag no longer points to the commit, a finding has no reason, a reason has no finding left, or a device would refuse the plugin, say for a command name another plugin has. A failing check cannot merge.
5. On merge, CI downloads the plugin at its commit and records each plugin's checksum in the bundle. A **checksum** is a fingerprint of a plugin's files: change one byte and it changes.
6. A device checks every plugin against those checksums before it writes anything. If one differs, nothing is written.

### What the scan cannot catch

The scan finds patterns: hidden text, secret paths, commands that skip safety and similar. It does not read intent. **Harmful instructions in plain words pass it.** Your reading of the text changes in step 3 is the only check for those.

## Follow a plugin's releases

`zkfy` lives in its own repo, and its entry in `config.json` follows its releases:

```json
"zkfy": {"source": "github:jasonsie/zkfy", "tag": "zkfy--v1.16.0", "follow": "latest", "install": "plugin"}
```

`agent-setup update`, with no version, prints the first line below when it brings a new version. It prints the second when a release is **held back**: it needs you before it can ship.

```text
plugin zkfy: 1.16.0 → 1.17.0
plugin daily-log: 1.2.0 is held back until you approve it. In the agent-setup repo: node bin/agent-setup.js plugin approve daily-log
```

With `"follow": "latest"`, CI ships the plugin's newest release: a tag `<name>--vX.Y.Z` in the plugin's repo. Tags with `-rc` are skipped. The `tag` in `config.json` is the fallback.

A release is held back for one of two reasons, and the build's log says which:

- The scan has a **finding**, a line it flags, with no reason under `accepted`. On a branch, run `node bin/agent-setup.js plugin approve <name>`: it moves `tag` to the newest release and lists the findings. Type the reasons, open the PR and merge, as in [Approve an outside plugin](#approve-an-outside-plugin).
- The release cannot be installed as it is. Its manifest is broken, say, or another plugin already has one of its skill or command names. Release the plugin again: approving does not cure this.

CI then tries the next older release, and the other plugins still ship. If devices would go back to an older version, the build stops and releases nothing, unless the newer tag was deleted.

After you tag a release, start a build:

```sh
gh workflow run follow.yml --repo jasonsie/agent-setup
```

That run ends when the build does, and fails when the build fails. If you start none, an hourly check does, though GitHub can skip an hour. After 60 days with no activity in the repo, GitHub turns the workflow off and refuses to start it. Turn it on again first: `gh workflow enable follow.yml --repo jasonsie/agent-setup`.

To take a release back, delete its tag in the plugin's repo and start a build the same way. Devices go back to the release before it with their next `agent-setup update`. If `config.json` names that tag too, run `node bin/agent-setup.js plugin approve <name>`, which moves `tag` to the newest release left, and merge. Until then every check and build fails.

What you give up: nobody reads these plugins' changes in this repo, hooks and commands included. Any pushed release tag ships if it passes the checks. Harmful instructions in plain words pass the scan, and here nobody does the reading that [would catch them](#what-the-scan-cannot-catch).

To stop at a version, remove `follow`, set `tag` to that version and run `plugin approve <name>`. Do all three: with `follow` removed and nothing else done, devices go back to the version in `config.json`.

Never follow a plugin that holds someone else's text, such as a fork.

## Whole plugins

Some plugins ship more than skills: commands, hooks or MCP servers. A skills-only install drops those. To keep them, mark the plugin entry `"install": "plugin"`. It needs a `source`:

```json
"my-plugin": {"source": "github:you/my-plugin", "tag": "v1.0.0", "install": "plugin"}
```

On a device, agent-setup registers the plugin with each agent's own plugin command, from the bundle's copy:

| Agent | Register | Remove |
|---|---|---|
| Claude Code | `claude plugin marketplace add <folder>`, `claude plugin install <name>@<marketplace>` | `claude plugin uninstall`, `claude plugin marketplace remove` |
| Codex | `codex plugin marketplace add <folder>`, `codex plugin add <name>@<marketplace>` | `codex plugin remove`, `codex plugin marketplace remove` |
| Pi | `pi install <folder>` | `pi remove <folder>` |
| Antigravity | `agy plugin install <folder>` | `agy plugin uninstall <name>` |

Codex and Antigravity keep a copy, so an update registers the plugin there again when its files changed. Claude Code and Pi read the bundle's folder in place.

- Each executable in the plugin's `bin/` is linked into `~/.local/bin`. A command is left out, and named in the output, when its name is this tool's or an agent's command, when another plugin's command has the name, or when something agent-setup did not make is already there.
- A plugin's `hooks/codex.json` is merged into `~/.codex/hooks.json`. Entries that are not agent-setup's keep their place and text.
- A plugin may depend only on another whole plugin of the default. agent-setup registers dependencies first.
- An agent that is not installed is skipped and named. The next run registers the plugin there. A command that fails makes the run exit 1, and the next run tries it again.

### Codex hooks

Codex runs a plugin's hooks only after you trust them once: open `/hooks` in Codex and trust them. Codex ties trust to a hook's place in the file, so when a plugin leaves the default, Codex may ask again for the hooks after it.

### After a fresh home

Tools that register themselves in an agent's own files are not agent-setup's. Run their own setup again, for example `herdr integration install claude`.

### Files only

`agent-setup --files-only` (on its own, or with `update` or `check`) writes files and links but runs no agent's plugin command. The cloud uses it.

## Cloud sessions

`cloud/environment.sh` sets up a claude.ai cloud environment with the default.

1. On claude.ai, make a new cloud environment and paste `cloud/environment.sh` as its setup script.
2. Start one session, then read `/opt/agent-setup-report.txt`. Set the environment variable `CLAUDE_CODE_PLUGIN_DIRS` to the value it prints. A cloud session loads whole plugins only through it.
3. The setup result is cached for about a week. A newer agent-setup release reaches the cloud when the cache is rebuilt. `/opt/agent-setup.log` holds agent-setup's output.

## What ships

Each suite's skills carry their author's prefix, so no two skills share a name.

| Plugin | Skills | Prefix | What it is for |
|---|---|---|---|
| `house-style` | 1 | none | writing for people: the company style and its templates |
| `tutor` | 1 | none | replies that teach the answer; needs `house-style` |
| `which-skill` | 1 | none | a table of every skill in the bundle, written when the bundle is built; a git checkout holds only its frame |
| `affaan-m-onboard` | 1 | none | getting to know an unfamiliar repo; needs `python3` |
| `learn` | 1 | none | keeps a session's lesson as a rule or a skill, through a PR you approve |
| `herdr` | 1 | none | drives Herdr panes and agents from inside a Herdr pane |
| `portable-plugin` | 1 | none | rules, check and release for a plugin that runs in all four agents |
| `mattpocock-skills` | 29 | `matt-` | Matt Pocock's engineering skills: grilling a plan, test-first work, PRs |
| `addyosmani-agent-skills` | 26 | `addy-` | Addy Osmani's production-grade workflows for each phase of building software |
| `obra-superpowers` | 15 | `obra-` | Jesse Vincent's method: brainstorm, plan, run subagents, debug, review. For Codex, Pi and Antigravity; Claude Code keeps its own synced copy |
| `addyosmani-clarity` | 1 | none | Addy Osmani's skill for clearer prose: co-write, rewrite, review, lint; lint needs `python3` |
| `addyosmani-pattern-dev` | 58 | `js-`, `react-`, `vue-` | patterns.dev's design and performance patterns for JavaScript, React and Vue |
| `cathrynlavery-diagram-design` | 1 | none | editorial diagrams and charts from a description |
| `tt-a1i-archify` | 2 | none | architecture diagrams traced from a repo's code |
| `poteto-pstack` | 60 | `poteto-` | Lauren Tan's (poteto) pstack workflows and engineering principles: `poteto-mode`, `poteto-architect`, `poteto-interrogate`, `poteto-statechart` |
| `mount-plan` | varies | none | Taiwan hiking trail sheets (offline HTML + phone-sized PDF) |
| `agent-flow` | varies | none | working rules for agents, enforced by hooks: a worktree per task, small explained commits, shipping and landing a PR; command `agent-flow`. Whole |
| `web-teardown` | varies | none | how a running website is built, from what a browser records; command `web-teardown`. Whole |
| `zkfy` | varies | none | Zettelkasten notes for an Obsidian vault; commands `vault-knowledge`, `zkfy-hook`; needs `web-clipper` for web pages and `agent-flow` to land notes. Whole |
| `daily-log` | varies | none | a daily work journal and the 04:00 pass that logs yesterday's work; command `daily-log`. Whole |
| `web-clipper` | varies | none | clip a web page into an Obsidian vault with its images; command `web-clipper`. Whole |

The prefix you type: `/matt-tdd`, `/addy-tdd-workflow`, `/obra-brainstorming`, `/poteto-architect`. The `obra-` skills are in Codex, Pi and Antigravity only. A skill from `addyosmani-pattern-dev` gets its framework as its prefix, and one from `poteto-pstack` gets `poteto-`, unless its name starts with it already.

Skills are links to one copy on the device. Rules, settings and app files are real files.

Skills-only plugins carry skills only. Whole plugins carry everything: commands, agents, hooks and MCP servers (see [Whole plugins](#whole-plugins)).

`affaan-m-onboard` runs `python3 facts.py` when an agent uses it, so it needs `python3`.

## Work on this repo

```sh
node --test test/*.test.js
```

No dependencies to install. Third-party licences are in `THIRD-PARTY-NOTICES.md`; this repo's own is `LICENSE` (MIT).
