---
name: learn
description: Keep what this session taught as a rule or a skill (a fix the person had to point out, a step the agent kept skipping, a recipe that got something working), through a proposal the person approves.
disable-model-invocation: true
argument-hint: "[the lesson to save] or nothing (finds it in the session)"
---

# Learn

What a session taught is gone next session unless it is written where the next one reads. A
**lesson** is that one thing, kept as a rule or a skill. Each step ends on its criterion.

## 1. Find the lesson

- **The person named it** (`/learn the e2e suite needs the stub server up first`): that is the
  lesson; go to step 2.
- **Bare `/learn`**: walk the session for two signals. A **turn-around**: the person pushed back,
  or an attempt broke and a later one held; pair the two and name what changed and why it
  mattered. A **recipe**: a sequence of commands or edits that finally got something running.

Done when you can state the lesson in one sentence, with its cause. When the session holds
nothing a later session would reuse, say so and stop.

## 2. Classify and scope

- **Rule**: something to keep in mind every turn: a limit, a convention, an output shape
  ("dates in UTC in every log line").
- **Skill**: something to load when a task calls for it: ordered steps, a command line with its
  flags, a lookup table ("rotate the staging certificates").

- **Global**: holds in every repository and every CLI.
- **Project**: holds in this repository. When unsure, project.

Every lesson lands in exactly one of these four places:

| | Project | Global |
|---|---|---|
| Rule | the project's `AGENTS.md` (create it when missing) | the person's folder's `rules.md` |
| Skill | `.agents/skills/<name>/SKILL.md`, with a link `.claude/skills/<name>` → `../../.agents/skills/<name>` | `skills/<name>/SKILL.md` in the ai-dotfiles repo |

The **person's folder** is the folder they run the installer in: it holds `config.json`, with
`rules.md` beside it. When you do not know where it is, ask. A global rule edit there reaches the CLIs on the
next run of the installer, so tell the person to run
`npx github:jasonsie/ai-dotfiles#v<installer version in config.json>` in that folder. A global
skill in the ai-dotfiles repo also needs an entry in `lib/installer/core.json` and in `package.json`'s `files`,
its name in `config.json`'s `features`, and a release of the installer.

All four CLIs read the project's `AGENTS.md`; Codex, Pi and Antigravity read `.agents/skills/`,
Claude Code only `.claude/skills/`: hence the link.

Done when the lesson has a kind, a scope, and so one cell of the table.

## 3. Find its home

Read every rule and skill in that cell. When one already covers the lesson's ground (it was
used and fell short, went stale, or missed this case), update it in place. For a new file, read
a neighbour and match its frontmatter and layout.

Done when every file in the cell is checked, and you hold one target, existing or new, with the
exact text to add or change.

## 4. Propose

Send one message, then wait:

1. **Lesson**: the sentence from step 1.
2. **Kind and scope**: rule or skill; project or global, and why.
3. **Target**: the file path, new or updated.
4. **Change**: the exact text, or a diff for an update.

The person reshapes it by replying; send the revised proposal each time. Write nothing yet:
their yes is what opens step 5.

Done when the person has said yes to one proposal.

## 5. Apply

- **Project**: when `git config --get worktree-guard.flow` prints `true`, edit through the
  `worktree-guard` skill; otherwise on a branch. Commit with the `small-commits` skill.
- **Global, in a cloud session** (`CLAUDE_CODE_REMOTE=true`): the clones there are the session's own, so
  stop at the approved text and give it to the person to apply on their machine.
- **Global rule**, outside a cloud session: edit `rules.md` in the person's folder. When that folder is a git repository, follow
  its `AGENTS.md` if it has one and commit with the `small-commits` skill. Then tell the person to run the
  installer there.
- **Global skill**, outside a cloud session: ask for the person's ai-dotfiles checkout (this skill's own folder is a copy the
  installer made, not a checkout). From it, run `ai-dotfiles worktree new docs/learn-<slug>`; edit in the
  worktree it prints, following that repo's `AGENTS.md`; commit, and run the `ship-pr` skill. Report the PR
  number: the person approves it like any other.

Done when the change is committed, the PR is open, or the person holds the global text.

Modeled on Antigravity's `/learn` command (https://antigravity.google/docs/commands/learn).
