---
description: Review code changes for actionable bugs and regressions
argument-hint: "[scope or focus]"
---
Perform a thorough, read-only code review.

Requested scope or focus: ${ARGUMENTS:-Review all staged and unstaged changes, including relevant untracked source and test files.}

## Review process
1. Read applicable repository instructions and inspect git status. Establish the review scope before proceeding. If there are no local changes and no explicit target, ask which commit, branch, or files to review.
2. Read the diff and surrounding code. Trace relevant callers, data flow, types, and tests rather than judging isolated lines. For branch reviews, compare against the merge base with the specified base branch; ask if the base is unclear.
3. Prioritize correctness, regressions, security, data loss, concurrency, error handling, and significant performance problems. Check API compatibility and edge cases where relevant.
4. Report only actionable issues supported by the code. For change reviews, focus on issues introduced by the changes, not unrelated pre-existing problems. Avoid speculative risks, style preferences, and unnecessary refactoring suggestions.
5. Use existing checks or targeted tests when useful and safe. Do not edit files, install dependencies, update snapshots, commit changes, or run destructive commands. Ask before checks that modify project files or access external services.
6. Verify each potential finding against surrounding code and existing safeguards. State any necessary triggering conditions and distinguish confirmed behavior from uncertainty.

## Output
Start with findings, ordered by severity:

### [P1/P2/P3] Short, specific title
- Location: `path/to/file:line` (use the smallest relevant range, preferably within the diff)
- Issue: Explain the concrete failure, when it occurs, and its impact.
- Suggested fix: Give a concise direction without applying changes.

Severity definitions:
- P1: High-impact issue that should block merging.
- P2: Important correctness or reliability issue that should be fixed.
- P3: Lower-impact but concrete bug worth fixing.

Do not invent findings to fill the format. If none are found, say: "No actionable findings."

End with a brief validation summary: what was reviewed, checks run and their results, and any remaining coverage gaps or assumptions. Keep the review concise; omit praise and generic advice.
