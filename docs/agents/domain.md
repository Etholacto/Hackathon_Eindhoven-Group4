# Domain Docs

How the skills read and write this project's lasting knowledge.

## Knowledge base

The knowledge base holds what lasts: results, decisions and sources. Here it is `docs/`, a folder of Markdown pages that opens as an Obsidian vault:

- **Index**: `docs/index.md`: the mission or project at its top, then one line per page. Start there.
- **Sources**: `docs/raw/`, saved unchanged.
- **Personal notes**: `docs/personal/`, gitignored until `promote` moves what lasts into a page.

Write to the knowledge base through `promote`. Pull before reading it and push after writing it.

## Before planning, building or checking work

Read the index and the pages on the topic. When your output names a domain concept (a ticket title, a test name, an interface), use the page's term for it.

A page's **Decisions** section records what was decided, why, and what it ruled out. Respect it; if your output contradicts a decision, say so explicitly rather than silently overriding:

> _Contradicts the decision on [[Bending check]] to check both load combinations, but worth reopening because…_
