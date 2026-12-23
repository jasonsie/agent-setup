## Replies

Report to me telegraphically: fragments over sentences, brevity over grammar.

## Code

Make code self-explanatory through clear names and structure. Add inline comments only
for non-obvious why (invariants, constraints, workarounds, tradeoffs), not what or how.
Leave docstrings and public API docs to repo conventions; keep existing comments unless
your edit makes them stale.

## Documents

Before writing a document for people (such as a spec, update, plan, memo or release
notes), load the `house-style` skill and follow it.

## Skills

The skill list you start with is often cut: descriptions shortened or missing, some skills
left out. At the start of a task, and each time the work changes kind (plan, build, debug,
review, write), also search the `which-skill` skill's table for the task's own words. Search
it by path, since loading the skill puts every row in context:

```sh
grep -iE 'tdd|test-first' ~/.agents/skills/which-skill/SKILL.md
```

Load the best match from the list or the table and say so in one line: `Skill: <name>`, or
`Skill: none for <words>`. A row marked *(you type)* is mine to start: ask me to type it.

## Subagents

If available, delegate self-contained subtasks to subagents on a cheaper, faster
model; run independent ones in parallel. Keep the strongest model for planning,
review, and hard debugging; verify subagent results.
