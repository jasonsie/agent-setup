# Agents working in this repo

agent-setup puts one default config on every device. Read `README.md` for what it does.

## Layout

```text
bin/agent-setup.js    reads the words typed
src/config.js         loads and checks the default       src/apps.js        where each agent reads things
src/files.js          safe read, write, link, checksum   src/settings.js    edits one settings file's text
src/plan.js           default + device → changes         src/agents.js      the settings and MCP part of the plan
src/apply.js          does the changes or undoes them    src/install.js     this tool's own copy on the device
src/bundle.js         builds, downloads, verifies        src/scan.js        the security scan
src/approve.js        plugin approve, plugin check       src/plugins.js     registers whole plugins in each agent
src/codexHooks.js     merges plugins' Codex hooks        src/whichSkill.js  the which-skill table, built into the bundle
vendor/smol-toml/
cloud/                the cloud environment's setup script
config/               config.json, dotfiles.json, rules.md
dotfiles/             the dotfiles, one folder each
plugins/              the owner's own skills, one folder each; outside plugins are fetched by approve and CI, git-ignored
test/                 node:test, one file per area
```

## Test

`node --test test/*.test.js`. Node 20+, no npm dependencies. Run it before every commit. Bare `node --test` also runs the tests of fetched plugins under `plugins/`.

## Rules

- Devices only ever run a bundle. Never make the tool run from a git checkout on a device.
- `plan()` compares the default with the device and returns changes; `apply()` makes them. Keep that split.
- Never write through a link. Touch only paths the default names. Back up what is replaced and was not ours.
- No macOS home-folder or Homebrew path, and no secret, in any tracked file. Write `~` paths. `test/repo.test.js` fails on one.
- Commits stay under 300 changed lines, one concern each. Subject `type(scope): outcome`, 72 characters or fewer. Then the trailers `Why:`, `Scope:` and `Verified:`, with no blank line between them. The owner's commit hook checks this, where it is installed: fix the cause, never bypass it.
- Never create or push to the public repo, tag, or release by hand. CI releases.

## Plugin reasons belong to the owner

Under a plugin's `accepted` in `config/config.json`, each finding has a reason: the owner's statement that they read it and accept it. Only the owner types these. An agent never writes or edits a reason, and never copies one to a new finding. If `plugin check` reports a finding with no reason, report it and stop.
