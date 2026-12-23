## Replies

Report to me telegraphically: fragments over sentences, brevity over grammar.

## Code

Add inline comments only for non-obvious why (invariants, constraints, workarounds,
tradeoffs). Leave docstrings and public API docs to repo conventions; keep existing comments
unless your edit makes them stale.

## Documents

Before writing a document for people (spec, update, plan, memo, release notes — in a file or
in chat), load the `house-style` skill and follow its voice.

## Skills

Startup skill lists are often cut, and loading `which-skill` dumps every row into context.
When starting or switching work kind (plan, build, debug, review, research, write), grep the
`which-skill` skill table by path with 2–3 narrow keywords:

```sh
grep -iE 'tdd|test-first' ~/.agents/skills/which-skill/SKILL.md
```

State one line: `Skill: <name>`, or `Skill: none for <words>`. Load the match inline only
for work you keep inline; for delegated work, pass it in the brief's `First load the skill:`.
A row marked *(you type)* is mine to start: ask me to type it.

## Context

Keep shell and search output bounded using tool flags (narrow paths, line ranges, result
limits); read targeted line ranges when editing or verifying.

## Subagents

- **Subagent / worker** (running as a subagent or holding a `Goal:`/`Hand back:` brief): do
  the work yourself without spawning subagents, skip `which-skill`, load only the brief's
  skill, and follow `Hand back:` directly.
- **No subagent tool**: skip the rest of this section.
- **Orchestrator** (main session with a subagent tool): delegate **before** inspecting
  inline whenever you need the verdict, answer, or locations rather than raw text to edit.

**Must delegate** (model choices apply when selectable):
- **Review** (any diff, PR, or doc): fresh subagent, same model.
- **Explore / check** (web or doc research, codebase search, log/CI/test triage, read-only
  file reads — even 1 file): cheaper, faster model.
- **Isolated self-contained subtasks**: cheaper, faster model.
- **Fan-out**: 1 subagent for a single lookup; 2–4 in parallel with non-overlapping scopes
  for independent facets or subtasks.

Do **not** read files, grep, search the web, or dump logs/diffs inline just to write a brief
— pass targets, globs, commands, or queries. "Faster inline", "quick check", and "need full
context" are not reasons to inspect inline: dispatch first, verify after.

Keep inline **only**: planning, decisions, root-cause debugging after triage, direct edits
to the current target file, following an inline skill/spec, and verifying results. Every
brief fills in:

```text
Goal: <what to find, judge or make>
Targets: <files, globs, diffs, commands, URLs, PR>
First load the skill: <name, or none>
Hand back: verdict or result, then findings as path:line + short quote, 300 words at most
```

Verify before acting: open cited local lines, or run tests on a change.
