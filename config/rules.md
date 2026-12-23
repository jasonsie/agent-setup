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

When you can start subagents and the task allows them, delegate:

- **Reviewing** a document or a diff: a fresh subagent on the same model as you.
- **Reading and checking** (docs, facts, links, logs, CI) that runs past about 300 lines: a
  cheaper, faster model.
- **Any other self-contained subtask**: a cheaper, faster model.

Keep in the main context: planning, deciding, hard debugging, and text you will edit or
follow. Run independent subagents in parallel. Every brief, to a subagent or to a worker in
another session, fills in:

```text
Goal: <what to find, judge or make>
Paths: <files, URLs, PR>
First load the skill: <name, or none>
Hand back: the verdict, then findings as path:line with a quote, 300 words at most
```

Verify a result where it points before you act on it: open the cited lines, or run the tests
on a change. When you are the one holding a brief, do the work yourself.
