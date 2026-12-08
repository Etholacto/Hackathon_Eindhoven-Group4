---
name: principles
description: "The three principles of the agent harness: one shared source of truth, an explicit and verifiable intent, transient work and lasting knowledge. Use when planning, implementing, verifying, closing or promoting work, or when deciding where something belongs."
---

# Principles

The skills of this harness follow three principles. A skill's steps say how; these say why, and decide every case the steps leave open.

## A single, shared source of truth

Every fact has one home that everyone can reach: the knowledge base `docs/agents/domain.md` names, the tracker `docs/agents/issue-tracker.md` names, or the code. Link to the home instead of copying what it holds.

- Pull before you start, push when you finish, so the next person starts from what you know.
- Write to the knowledge base through `promote`; a standard can also come in through `retro`.

## An explicit, verifiable intent

Work starts from a ticket with acceptance criteria, written by `scope`. Each criterion is an observable result that a check can confirm.

- One ticket, one branch, one fresh session.
- Done means every criterion has a check that was run and looked at (`verify`), and the outcome is written on the ticket (`close`).

## Work is transient, knowledge persists

Everything created while working (branches, `verify/<ticket>/` output, personal notes) names its ticket and is removed when the work ends. The ticket itself is retired: `promote` moves what lasts into the knowledge base, and after that no one works from the ticket again and no page links to it. The tracker keeps it as a record, the way Git keeps deleted files; merged code stays in Git.
