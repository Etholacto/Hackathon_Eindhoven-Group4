---
name: promote
description: "Go through the closed tickets and personal notes, move what lasts into the knowledge base so each fact has one home, and retire every ticket and note you went through."
disable-model-invocation: true
---

<!-- Ours: Matt Pocock's skills keep knowledge in GLOSSARY.md and ADRs, written while designing. Promote moves results and decisions from finished work into the knowledge base (principles: one source of truth; work is transient, knowledge persists). -->

# Promote

The knowledge base is the team's long-term memory, so it holds only what lasts, each fact in one place. Promote also ends closed work: every ticket it goes through is retired, whether anything of it lasts or not. Call the Skill tool with `principles` first.

Read `docs/agents/issue-tracker.md` for the tracker and `docs/agents/domain.md` for the knowledge base: where it lives, its index and the personal-notes folder. If either is missing, tell the user to run `/setup-agent-harness` and stop.

1. **Pick what lasts**, reading every closed ticket not yet retired (its outcome and log entries) and the personal notes the user names. Across them, look for:
   - a **result**, with the commit or run it came from;
   - a **decision**, with its reason and the options it ruled out;
   - a **source** (paper, data sheet), saved unchanged in the knowledge base's `raw/` folder.

   Often nothing of a ticket lasts; then it is only retired. Related items from several tickets go onto one page.
2. **Find its home.** Search the knowledge base for a page on the topic and extend it; create a new page only when none fits.
3. **Write it short**: what is true, why, and a link to the commit or result that shows it (the ticket is retired next). A decision goes into the page's **Decisions** section, with its reason and the options it ruled out. Link related pages with `[[wikilinks]]`.
4. **Index a new page** in the knowledge base's index with one line. Create the index if it doesn't exist yet.
5. **Retire** every ticket you went through, as the tracker file describes, and delete the personal notes you used.
6. **Commit and push** to the main branch; where it is protected, open a pull request.

Done when every fact that lasts sits on exactly one page that the index reaches, and every ticket and note you went through is retired.
