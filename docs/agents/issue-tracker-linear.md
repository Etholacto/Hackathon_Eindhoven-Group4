# Issue tracker: Linear

Issues for this repo live in Linear, team **`<TEAM>`**. Use the Linear MCP server for all operations. A ticket is a Linear issue.

The team is still open: replace `<TEAM>` above with your team's identifier, the prefix in its issue IDs (for example `HACK` in `HACK-12`), or ask your agent to. It is not a secret; access goes through each person's own sign-in to the Linear MCP server.

## Conventions

- **Create an issue**: `save_issue` with `team`, `title` and `description`. The description holds the acceptance criteria as a checklist (`- [ ] ...`).
- **Read an issue**: `get_issue` with `includeRelations: true` for its blockers, then `list_comments` for its comments.
- **List issues**: `list_issues` with `team`, and `state`, `label` or `query` as filters. Results are paged: follow `cursor` while `hasNextPage` is true.
- **Make an issue a sub-issue of a parent**: `save_issue` with `parentId`.
- **Blocking**: Linear's native relation, `save_issue` with `blockedBy`. An issue is unblocked when every blocker is Done.
- **Comment on an issue**: `save_comment` with `issueId`.
- **Apply / remove labels**: `save_issue` with `addLabels` / `removeLabels`, never `labels` (it replaces all labels).
- **Close**: post the explanation with `save_comment`, then `save_issue` with `state: "Done"`.

## When a skill says "publish to the issue tracker"

Create a Linear issue in team `<TEAM>`.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above. The user will normally pass its key, like `HACK-12`.

## Agent harness operations

Used by `implement`, `verify`, `close` and `promote`.

- **Start**: `save_issue` with `state: "In Progress"` and `assignee: "me"`. The ticket's branch is the issue's `gitBranchName` (in Linear: Cmd/Ctrl+Shift+. copies it).
- **Log entry**: a comment whose first word is its kind in bold: **Checks**, **Verify** or **Outcome**.
- **Tick a criterion**: `save_issue` with `patch`, replacing its `- [ ]` with `- [x]` and the link to its proof.
- **Find closed tickets not yet promoted**: `list_issues` with `team` and `state: "Done"`, keeping the issues without the label `promoted`.
- **Retire**: `save_issue` with `addLabels: ["promoted"]`. Create the label once if the team lacks it (`create_issue_label`).
