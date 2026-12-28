---
name: portable-plugin
description: "Plugins that run in Claude Code, Codex, Pi and Antigravity from one repo: the rules a plugin's files follow, the check, and the release. Use when building or changing a plugin meant for all four CLIs, releasing one, or when a plugin works in Claude Code but not in another CLI."
---

# Portable plugin

A plugin lives in its own GitHub repo, one plugin at the repo root, in the Claude Code plugin
format. Two ways it reaches a CLI, and the repo has to work for both:

- **Each CLI's plugin manager**, at a **release tag**: Claude Code and Codex from its marketplace,
  Antigravity by loading or converting it, Pi as a package. What then works in each CLI is up to the
  plugin's own files.
- **agent-setup**, from the default's `config/config.json`: an entry
  `"<name>": {"source": "github:<owner>/<repo>", "tag": "<name>--v<version>"}` makes it link the
  plugin's skills into each agent. Only skills are linked. A plugin that brings more (hooks,
  commands, MCP servers, agents) adds `"install": "plugin"`: agent-setup then keeps the whole plugin
  in its bundle and registers it through each agent's own plugin system (`claude plugin install`,
  `codex plugin add`, `pi install`, `agy plugin install`), links every executable in `bin/` into
  `~/.local/bin`, and merges `hooks/codex.json` into `~/.codex/hooks.json`.

A feature a CLI cannot load as shipped is a **gap**: fill it with that CLI's own feature where one
exists, otherwise name it in the README's support table.

The plugin commands below were run on 2026-12-18 with Claude Code 2.1.352, Codex 0.178.0,
Antigravity 1.6.0 and Pi 1.7.0. The hook facts were checked with Codex 0.172 and Antigravity 1.5.32.

## Steps

1. **Change** the plugin by the rules below. Done when every rule holds or its gap is in the
   README's support table.
2. **Check**, from the plugin folder. Done when all four pass:
   - `claude plugin validate .` reports no error.
   - `agy plugin validate .` passes, without `--strict`: strict mode fails on the expected warnings.
     In a repo that also serves Claude Code and Codex, the only warnings are `.mcp.json` and a root
     `AGENTS.md`, "never loaded" by Antigravity. Any other warning is a defect. A line that starts
     with `·` is a note, not a warning.
   - Every frontmatter (skills, agents, commands) loads with a strict YAML parser: the YAML
     check below prints nothing and exits 0. Pi skips a skill that fails, silently, and
     `claude plugin validate` flags only agents.
   - The trial install below lists every skill in every CLI. Codex and Pi have no validator:
     this listing is their check.
3. **Release**: bump `version` in `.claude-plugin/plugin.json` (and in `package.json`, the same
   number, when the repo has one), merge, then run `claude plugin tag --push` from the plugin folder.
   Then take the path that the plugin's entry in agent-setup's `config/config.json` calls for.
   - It has `"follow": "latest"`:
     1. Run `gh workflow run follow.yml --repo jasonsie/agent-setup`. It prints a run URL;
        the number at its end is the follow id. If it says that the workflow is disabled, run
        `gh workflow enable follow.yml --repo jasonsie/agent-setup` and start it again. Run
        `gh run watch <follow id> --repo jasonsie/agent-setup --exit-status --interval 30`. It ends
        with the build, after 1 to 7 minutes.
     2. It failed: `gh run view <follow id> --repo jasonsie/agent-setup --log` prints the URL of
        the ci run it started; the number at its end is the ci id. If
        `gh run view <ci id> --repo jasonsie/agent-setup --json conclusion --jq .conclusion` says
        `cancelled`, a newer ci run on `main` replaced it. Take that run's id from
        `gh run list --repo jasonsie/agent-setup --workflow ci.yml --branch main --limit 1 --json databaseId`,
        watch it as in 1, and go on to 3 when it passes. For any other failure, show the owner the
        output of `gh run view <ci id> --repo jasonsie/agent-setup --log-failed` and stop. When the
        log has no ci run URL, use the follow id there.
     3. It passed: run `gh release view --repo jasonsie/agent-setup --json body --jq .body`.
        It names the new tag, not as held back: run `agent-setup update`, and the release is done.
        It names the tag nowhere: tell the owner and stop.
     4. It marks the new tag held back: the log of the ci run that built it says why. Get that run's
        id with
        `gh run list --repo jasonsie/agent-setup --workflow ci.yml --branch main --status success --limit 1 --json databaseId`,
        then run `gh run view <that id> --repo jasonsie/agent-setup --log | grep 'is held back:'`.
        If every reason for the new version reads `no reason yet for <rule> <file>:<line>`, run
        `node bin/agent-setup.js plugin approve <name>` on a branch of the agent-setup checkout; the
        owner types each reason. Open the PR and ask the owner to merge it. Go on only once
        `gh pr view <number> --repo jasonsie/agent-setup --json state,mergeCommit --jq '.state, .mergeCommit.oid'`
        prints `MERGED` and a commit; on `CLOSED`, stop. Then
        `gh run list --repo jasonsie/agent-setup --workflow ci.yml --commit <commit> --json databaseId`
        gives the id of the ci run that builds it; an empty list means GitHub has not made the run
        yet, so run the command again after a few seconds. Watch that run as in 1, handle a failure
        as in 2, then go to 3. For any other reason, `approve` cannot help: fix the plugin and
        release it again.
   - It does not: in the agent-setup checkout, on a branch, set the entry's `tag` to the new one
     (add `"install": "plugin"` when it brings more than skills) and run
     `node bin/agent-setup.js plugin approve <name>`. It resolves the tag to a commit, scans the
     files and writes `commit`, `checksum` and the findings into the entry; the owner types a reason
     for each finding. Open the PR; devices get the release with `agent-setup update` after the
     merge. Done when the tag is on GitHub and `plugin check` in the agent-setup checkout reports no
     finding without a reason.

## Rules

- **Release tags** are `<name>--v<version>`, made by `claude plugin tag --push`, which checks
  that `plugin.json` and the marketplace entry agree, needs a clean tree and refuses an existing
  tag. Every CLI installs that tag. Claude resolves dependency ranges against these
  tags. agent-setup pins one, or ships the newest when the entry has `"follow": "latest"`.
- **One version**, in `.claude-plugin/plugin.json`, repeated in `package.json` when there is one.
  The entry in `.claude-plugin/marketplace.json` points at `./` and leaves `version` out; Claude's
  validator warns when there are two.
- **Nothing runs at install**: no `preinstall`, `install` or `postinstall` script, no link leading
  out of the repo and no invisible zero-width or bidirectional character; agent-setup's scan reports
  each as a finding.
- **Strict-YAML frontmatter**: write `description` and any other value with punctuation as a
  double-quoted string. A plain value holding `: ` breaks the parse; Pi then skips the skill and
  Antigravity the agent.
- **Skills, not commands**: every entry point is a skill, `skills/<name>/SKILL.md`, its `name`
  equal to its folder. Skills may sit one folder deeper, grouped by type
  (`skills/<type>/<name>/SKILL.md`), when `.claude-plugin/plugin.json` and
  `.antigravity-plugin/plugin.json` list each type folder under `skills`; Codex and Pi find them
  without a list. Codex and Pi load no `commands/`; Antigravity turns commands into
  `<plugin>-cmd-<name>` skills only when it converts a plugin, which the native manifest below
  stops.
- **Paths relative to the skill folder**: a skill names bundled files from its own folder, such
  as `../../scripts/clip_note.py`. Only Claude fills in `${CLAUDE_PLUGIN_ROOT}` in skill, command
  and agent text; Codex sets it for hook commands only, Antigravity and Pi never, so elsewhere it
  reads as an empty path.
- **Other skills by bare name**: write "the `query` skill", never `zkfy:query`. Claude and Codex
  list plugin skills as `<plugin>:<skill>`; Antigravity and Pi list the bare name.
- **Commands on PATH in `bin/`**: an executable that finds its own files through its resolved
  path, since a link may run it. Claude puts a plugin's `bin/` on its shell's PATH; agent-setup links every
  executable of an `"install": "plugin"` plugin into `~/.local/bin`, so the other CLIs find it too.
  Callers, other plugins included, run the bare name: the installed copy moves with every version.
- **Settings outside the plugin**: every version replaces the installed copy, read-only in
  Antigravity, so user settings live in `~/.config/<plugin>/`.
- **Hooks**: Claude's go in `hooks/claude.json`, named by `"hooks": "./hooks/claude.json"` in
  `.claude-plugin/plugin.json`. Ship no `hooks/hooks.json`: Codex loads it by itself, even when
  `.codex-plugin/plugin.json` says `"hooks": []`. Codex ties the trust of a plugin's own hooks to the
  plugin's version, so they stop after every update; hooks in `~/.codex/hooks.json` that call a fixed
  command keep their trust. So the plugin ships its Codex hooks in `hooks/codex.json`, each calling
  `~/.local/bin/<its command>`, and agent-setup merges them into `~/.codex/hooks.json`; the user
  trusts them once in `/hooks`. Codex sends file edits as the tool `apply_patch`, matched as
  `Edit|Write`, with the whole patch in `tool_input.command` and no `file_path`. Antigravity needs
  its own `hooks.json` at the plugin root: named groups, its tool names verbatim (`write_file`,
  `edit_file`, `read_file`, `run_command`: the file is in `Path`, the command in `CommandLine`, and
  `run_command` has no folder argument; the older `write_to_file`, `replace_file_content`,
  `multi_replace_file_content` and `view_file` never fire), the plugin root as working directory,
  relative script paths. Antigravity needs a reinstall after a plugin update, which agent-setup
  does. Pi has no hook file: an extension in `extensions/` calls the same scripts from
  `pi.on("tool_call", ...)` and returns `{ block: true, reason }` to refuse a call.
- **MCP servers**: `.mcp.json` serves Claude and Codex. Antigravity needs `mcp_config.json` at
  the plugin root, a remote server under `url` or `serverUrl`; its converter drops a remote
  server's URL. Pi loads no plugin MCP server: the Pi extension registers each one with
  `pi.registerMcpServer(name, config)`.
- **A native manifest for Antigravity**: `.antigravity-plugin/plugin.json` (`name` in kebab-case,
  `version`, `description`, `author`) makes `agy plugin install` load the plugin as is, reading
  `skills/`, `agents/`, `rules/`, `hooks.json` and `mcp_config.json` at the root. Without it,
  Antigravity converts the Claude format, which breaks hooks and remote MCP servers.
- **Agents Antigravity accepts**: `name` in the frontmatter (Claude takes it from the filename;
  Antigravity skips a nameless agent) and `model` `inherit` or left out. Claude's `sonnet` and
  `opus` are not Antigravity tiers, so it skips such an agent. A prompt file that a general
  subagent reads can live outside `agents/`, where no CLI loads it as an agent.
- **Skill bodies under 24000 bytes**: Antigravity loads only the first 24000 bytes of a
  `SKILL.md`; move detail into files the skill points at.
- **Steps without a subagent**: a step that delegates to a subagent says what to do in a CLI
  without one, as in Pi: read the agent file and do the work in the session.
- **Dependencies**: list a plugin under `dependencies` in `plugin.json`, with a range, only when
  nothing works without it. While a listed one is absent, Claude Code loads none of the plugin, and
  the other CLIs ignore the list. When only some skills need a tool, those check for it at their
  start and name the fix. Either way, say in the README which other plugins to install.
- **Pi package**: Pi installs the repo as a package and loads `skills/`, `extensions/` and
  `prompts/` by convention; a `package.json` with a `pi` key is needed only to load other
  folders.
- **README support table**: a row per feature (skills, commands on PATH, hooks, MCP servers,
  agents), a column per CLI, each gap named.

## YAML check

Run from the plugin folder; it needs PyYAML (`python3 -m pip install pyyaml`). Each failing file
is printed with the parser's reason.

```bash
python3 - <<'EOF'
import glob, sys, yaml
bad = 0
for path in sorted(glob.glob('skills/**/SKILL.md', recursive=True) + glob.glob('agents/*.md') + glob.glob('commands/*.md')):
    try:
        yaml.safe_load(open(path).read().split('\n---', 1)[0].removeprefix('---'))
    except yaml.YAMLError as error:
        bad += 1
        print(f'{path}: {error}')
sys.exit(1 if bad else 0)
EOF
```

## Trial install

Run from the plugin folder; each line uses a throwaway home, so the real config stays as it is.
Read `<marketplace>` from `.claude-plugin/marketplace.json`.

```bash
( export CLAUDE_CONFIG_DIR="$(mktemp -d)"; claude plugin marketplace add "$PWD" && claude plugin install <name>@<marketplace> && claude plugin list --json )
( export CODEX_HOME="$(mktemp -d)"; codex plugin marketplace add "$PWD" && codex plugin add <name>@<marketplace> && codex debug prompt-input hi | grep -o '<name>:[a-z0-9-]*' | sort -u )
( export HOME="$(mktemp -d)"; agy plugin install "$PWD" && agy plugin list --json )
( export PI_CODING_AGENT_DIR="$(mktemp -d)"; pi install "$PWD" && (echo '{"type":"get_commands"}'; sleep 8) | pi --mode rpc --no-session | grep -o '"skill:[^"]*"' )
```

Pi's line holds stdin open for 8 seconds, the time Pi takes to start and answer; an empty
listing on a slow start means raise the `sleep`, not that the skills failed.

A released tag installs the same way from GitHub: `'<owner>/<repo>#<tag>'` for Claude,
`<owner>/<repo> --ref <tag>` for Codex, `https://github.com/<owner>/<repo>/tree/<tag>` for
Antigravity (it ignores a `#<tag>` suffix), `git:github.com/<owner>/<repo>@<tag>` for Pi.
