# AGENTS

This repository is one team's hackathon project. The team works in it together, people and agents.

## Where things go

- **Code**: `src/`.
- **Data**: `data/`. Large files go through Git LFS.
- **Knowledge**: `docs/`, an Obsidian vault. Start at `docs/index.md`; the mission or project is at its top.
- **Tasks**: Linear, team `TEN` (Group 4). See `docs/agents/issue-tracker.md`.

## Working together

- **Start** every session with `git pull --rebase` on `main`, before you read or change any file.
- **After a pull** that brings in commits, run `git diff --name-only ORIG_HEAD HEAD -- AGENTS.md CLAUDE.md .agents docs/agents` and re-read every file it lists: the copy in your context is out of date.
- **Code** goes through the issue's branch and a pull request (`/implement`, `/close`): one issue, one branch.
- **Knowledge** goes to `main` through `/promote`.
- **Instructions** (`AGENTS.md`, `.agents/skills/`, `docs/agents/`) go to `main` directly: commit and push each change right away, so every teammate's agent runs on the same rules.
- **Rejected push**: `git pull --rebase`, resolve the conflict, push again; never force-push.
- **Personal notes** stay in `docs/personal/` and never sync.

Secrets stay in your password manager or environment, never in files, issues or commits.

## Agent skills

### Issue tracker

Linear, team `TEN` (Group 4), through the Linear MCP server. See `docs/agents/issue-tracker.md`.

### Domain docs

The knowledge base is the `docs/` vault. See `docs/agents/domain.md`.
