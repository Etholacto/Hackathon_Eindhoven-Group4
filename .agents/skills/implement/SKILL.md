---
name: implement
description: "Implement one ticket on its own branch: agree the checks, build them first, verify in every iteration, open a pull request."
disable-model-invocation: true
---

<!-- Built from Matt Pocock's skills 1.3.2 (https://github.com/mattpocock/skills, MIT, see LICENSE-mattpocock-skills): skills/engineering/implement, with skills/engineering/tdd as the reference file tdd.md. Changes: one ticket per session on its own branch (principle: explicit intent); a check is agreed for every acceptance criterion before building, a test or an outcome check, because results in domain work are often plots and values rather than code paths; `verify` replaces "run the test suite" and `code-review`; the work ends at an open pull request, which a person reviews and `close` merges; the last `verify` runs in a fresh agent, because Matt's `code-review` reviews with fresh eyes. -->

# Implement

Implement the ticket the user names, and only that ticket. Call the Skill tool with `principles` first.

The issue tracker should have been provided to you in `docs/agents/issue-tracker.md`. If not, tell the user to run `/setup-agent-harness`.

1. **Read the ticket** as the tracker file describes, and state its title and acceptance criteria before starting. If the reference is ambiguous, ask. If a ticket it is blocked by is still open, stop and tell the user.
2. **Branch.** Pull the main branch, then work on the ticket's own branch, named after the ticket. Start the ticket as the tracker file describes.
3. **Agree the checks** with the user, one per acceptance criterion: a **test** at a seam, or an **outcome check** (a plot, render, screenshot, or a value within limits) that `verify` builds into `verify/<ticket>/`. When only a person can decide a criterion, add "(judged by a person)" to its line. Post the list as a **Checks** log entry on the ticket, then wait for the user's yes before building. When no one can answer (an unattended run), mark the entry *unconfirmed*, go on, and list it first in the pull request description.
4. **Build the checks first.** Tests go red → green, one slice at a time, following [tdd.md](tdd.md); an outcome check exists before the output it checks.
5. **Verify in every iteration.** Call the Skill tool with `verify` after each change that produces output. Fix and repeat until it reports ready to merge.
6. **Verify with fresh eyes.** Start a subagent that runs `verify` with only the ticket's ID and the branch, and posts the **Verify** entry. Fix what it reports and run it again until its verdict is ready to merge.
7. **Commit and push** to the ticket's branch, with commit messages that name the ticket, and open a pull request that names it. Files the work generates (caches, build output, check outputs outside `verify/`) go into `.gitignore`, not into the commit.

Work outside the ticket's scope stays off this branch: note it for the user.

Done when the fresh agent's **Verify** entry on the ticket says ready to merge and the pull request is open for a person to review and merge.
