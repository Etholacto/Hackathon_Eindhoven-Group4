# Hackathon template

A starting point for a team hackathon project with people and coding agents, with the [agent-harness](https://github.com/luca-bettermann/agent-harness) skills installed and set up.

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/environment-dark.svg">
  <img alt="Instructions sit above Knowledge, Tasks and Code and instruct each of them; retro loops on Instructions. Knowledge and Tasks connect by scope and promote, Tasks and Code by implement and close; verify loops on Code." src=".github/environment-light.svg">
</picture>

Each arrow is a skill you call in your agent:

| Call | What it does |
| --- | --- |
| `/scope` | grills you on an idea, then cuts it into issues with acceptance criteria |
| `/implement` | works one issue on its own branch |
| `/verify` | checks the work against every criterion |
| `/close` | ticks the criteria, writes the outcome, merges |
| `/promote` | moves what lasts into `docs/` |
| `/retro` | proposes changes to `AGENTS.md` and the skills |

`AGENTS.md` says where code, data, knowledge and tasks go. The [agent-harness README](https://github.com/luca-bettermann/agent-harness#readme) explains the concept.

## Start

1. Click **Use this template**, clone your new repository and run `git config pull.rebase true` in it once.
2. Write your mission at the top of `docs/index.md`. The `docs/` folder opens as an [Obsidian](https://obsidian.md) vault.
3. Pick your task manager. By default, tasks are local Markdown files in `.scratch/`. For Linear, connect its MCP server (Claude Code: `claude mcp add --transport http linear-server https://mcp.linear.app/mcp`, then sign in through `/mcp`) and tell your agent: "We use Linear, team ABC."
4. Run `/scope`.

<details>
<summary><strong>Windows: Claude Code doesn't list the skills</strong></summary>

Git on Windows checks out the links in `.claude/skills/` as plain text files unless symbolic links are enabled. Turn on Developer Mode and clone with `git clone -c core.symlinks=true …`, or replace the folder with a junction from the repository root:

```bat
rmdir /s /q .claude\skills
mklink /J .claude\skills .agents\skills
```

</details>

## Beyond the hackathon

The skills are [agent-harness](https://github.com/luca-bettermann/agent-harness) v1.0.0, built from [Matt Pocock's skills](https://github.com/mattpocock/skills). For your own projects, install them with `npx skills add luca-bettermann/agent-harness -g` and run `/setup-agent-harness` in each project.

## License

MIT, see [LICENSE](LICENSE). The skills carry Matt Pocock's MIT license in each folder they are built from.
