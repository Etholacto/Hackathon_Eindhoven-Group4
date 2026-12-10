---
name: close
description: "Finish a ticket: confirm a current verify verdict, tick every criterion, write the outcome on the ticket, merge, and close it, ready for promote."
disable-model-invocation: true
---

<!-- Ours: Matt Pocock's skills end at the commit. Close writes the outcome on the ticket and removes what the work created (principle: work is transient, knowledge persists). -->

# Close

Close finishes the work on one ticket, so the ticket alone tells what was built and why. What lasts is `promote`'s job, later. Call the Skill tool with `principles` first.

The issue tracker should have been provided to you in `docs/agents/issue-tracker.md`. If not, tell the user to run `/setup-agent-harness`.

1. **Read the ticket** as the tracker file describes: its acceptance criteria and its log entries, with the last **Verify** entry.
2. **Check the verdict.** Use the last **Verify** entry when its verdict is ready to merge and it names the branch's current head commit. Otherwise run the `verify` skill on the ticket's branch or pull request. A verdict of changes needed keeps the ticket open: name what fails and stop.
3. **Tick each criterion** with a link to its proof: the **Verify** entry or a commit. A criterion judged by a person is ticked only with their confirmation.
4. **Write the outcome** as an **Outcome** log entry: what was built, the decisions made and their reasons, and links to the commits. Write it for someone who reads only the ticket.
5. **Merge.** If the work is not yet on the main branch, ask the user whether to merge it now; merge on their yes, otherwise stop. Ticking and the outcome come first, because a tracker may close the ticket on merge.
6. **Report findings.** List each new finding from the work to the user, who drops it, adds it to the **Outcome** entry for `promote`, or starts `scope` with it.
7. **Clean up**: delete the ticket's branch and its folder `verify/<ticket>/`.
8. **Close the ticket** as the tracker file describes, if the merge has not already. A closed ticket is ready for `promote`.

Done when the work is merged, every criterion links its proof, the **Outcome** entry is on the ticket, and nothing of the work is left but its commits and the ticket.
