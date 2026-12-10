---
name: verify
description: "Check work against its ticket, every acceptance criterion and the repo's standards, and report whether it is ready to merge. Use after each change that produces output, before calling work done, and on a pull request before merging."
---

<!-- Ours. It takes the place of Matt Pocock's `code-review` and "run the test suite": it reviews the diff against the standards and the ticket like `code-review`, and adds outcome checks, because results in domain work are often plots and values rather than code paths. -->

# Verify

An agent sees what its work does only when it looks. Verify checks work against its ticket, the same way at two moments: in every iteration, by whoever does the work; and on the pull request, by whoever reviews it, or by an agent they start. Verify reports; merging belongs to `close`.

The input is the ticket: inside `implement`, the ticket being worked on; on a pull request, the ticket it names. If none is named, ask. Read it as `docs/agents/issue-tracker.md` describes. Everything you generate to look at goes to `verify/<ticket>/` (gitignored), named by the ticket's ID exactly as the tracker writes it, for example `verify/DEV-12/moment.png` or `verify/12/moment.png`.

1. **Criteria.** Give each acceptance criterion its agreed check (the **Checks** log entry), building any that is missing:
   - a **test**, with the project's own test runner, beside the code;
   - an **outcome check**: the output has the right form (types, schemas, file formats, counts) and is right (domain limits, a hand calculation, and often a **visual**: a plot, render or screenshot saved to `verify/<ticket>/`, opened, and described in one sentence);
   - **judged by a person**: save and describe the visual like any other; the person decides.

   A new check must fail when the criterion fails: where you can, run it once without the change and see it go red.
2. **Run every check**, open every image in `verify/<ticket>/` the change touched, and read logs and error output in full.
3. **Standards.** Read the diff since the branch left the main branch: does it follow the repo's documented standards (`AGENTS.md` or `CLAUDE.md`, `CODING_STANDARDS.md` if it exists, the knowledge base `docs/agents/domain.md` names, and for tests the rules in the `implement` skill's `tdd.md`), and does everything in it belong to the ticket? Work outside the ticket is noted for the user.
4. **Fix and repeat** while doing the work, until every check passes. On a pull request, list what fails instead.
5. **Report.** While doing the work, report each run to the user; when the verdict is ready to merge, and on a pull request, post a **Verify** log entry on the ticket: the commit it checked, each criterion with its check and result, the standards findings, one line naming what was not checked, and a verdict: **ready to merge** or **changes needed**.

Done when every acceptance criterion has a check you ran and saw pass (for one judged by a person: its visual is saved and described), the diff was read against the standards, and the **Verify** entry with its verdict is on the ticket.
