# Feature request: Claudia as a participant, not a runner

Status: proposal, not started. Source: a conversation between the developer and Claudia.

## Problem and motivation

Today Claudia mostly carries messages. She tells the developer what a session asks, passes an
answer back, reads the Work board digest out loud and hands out work when told to. The goal of
the work stays the developer's alone: Claudia doesn't own any part of it, doesn't keep track of
what was agreed, and only reports a problem when the board's rules already flag it. The
conversation asked for her to act more like a team member who shares the goal.

## What she would be able to do that she can't now

1. **Own a piece of a goal.** A part of the work (for example one ticket, or one step of it) is
   hers to see through. The board shows that it's hers.
2. **Remember what was agreed and follow it through.** "Agreed: the login PR is reviewed before
   Friday" is kept as an agreement, not just a line in her logbook. She checks on it and reports
   when it's done or slipping.
3. **Say so when she is stuck.** When she can't move her piece forward (no session answers, she
   lacks access or a decision), she tells the developer what blocks her and what she needs.
4. **Notice a stalling ticket and suggest what to do.** When a board item stops moving, she says
   so and proposes one next step (for example "ask the session for a status", "ping the reviewer"
   or "move the ticket to review"). The developer decides.
5. **Choose her own daily picture without being asked.**

## What she has today

- The board, through the companion protocol (`board`, 0.11): each item's lane, ticket status
  and assignee, PRs with review and CI state, `reasons` it needs the developer, the `tabId` of
  the session working on it, and `updated` (newest change).
- The board digest (at most 8 items, most pressing first) and `projects`, `openSession`,
  `notify` and `presence` (see [companion.md](companion.md)).
- Stall signals are limited to the board's own reasons: a session waiting on a prompt, failed
  CI, changes requested, approved and ready to merge, and ticket status lagging behind its PR
  (`boardDrift`). Nothing says how long an item has been in its current state.
- In her own app: a logbook of everything said, habits the developer gave her, and a daily
  picture she already picks once a day (ai-face `backdrop.ts`).

## What she would need from claude-term

- **Time in state per board item:** when the ticket entered its current status, when its PRs
  last changed (commit, review, CI) and when its session last did a turn. `updated` alone can't
  tell "quiet for 3 days" from "quiet for an hour after a busy morning".
- **Session state per item:** whether the linked session is idle, waiting or working, and
  since when. (Assumption: the existing tab status can supply this.)
- **Ownership on the board:** a way to mark an item, or part of one, as Claudia's, set by the
  developer or proposed by her and confirmed. It's shown on the board card.
- **Agreements tied to board items:** a small record per agreement: what, on which item,
  by when, who follows up, and its state (open, done, slipping). Claudia can create one after the
  developer confirms, read them, and update their state. Assumption: claude-term stores them,
  next to the board, so they survive a Claudia restart and are visible on the board.
- **A way to raise "stuck" or "stalling":** a board-level signal (badge or reason on the item)
  besides her voice, so it's still there when the developer wasn't listening. Assumption: this
  can reuse the existing `reasons` list.
- **Picture:** nothing from claude-term as far as known. This belongs in ai-face (see open
  questions).

## Open questions

1. What is a "goal": one ticket, an epic, a set of board items, or something the developer
   names out loud? This decides what "owning a piece" means.
2. What may Claudia do on her own for her piece: only nudge sessions and the developer, or
   also start sessions, move tickets or merge? Today she asks before acting.
3. When does an item count as stalling: a fixed number of working days per lane, or relative to
   how long similar items usually take?
4. Where do agreements live: in claude-term (shared, visible on the board) or in Claudia's own
   memory? Should the developer see and edit them?
5. ~~Daily picture: more freedom, or a set time without a prompt?~~ Answered: she gets more
   freedom in what she picks or makes, as one of her habits already asks. This is ai-face work.
6. How much may she speak up: a stalling notice once per item per day, only in her morning
   briefing, or whenever she notices? Whatever the answer, she must not repeat the same stuck
   or stalling notice over and over (say every hour); the exact rhythm is for the developer to
   decide.

## Suggested small start

1. **Stalling, read-only.** Add time in state to the board items claude-term sends (ticket
   status since, last PR activity, session idle since). Claudia mentions stalling items in her
   briefing with one suggested next step; the developer decides. No new permissions, no
   ownership yet.
2. **Agreements.** Add the agreement record and let Claudia create one when the developer agrees
   something with her, then check it at its due time and report.
3. **Ownership and "stuck".** Let one board item be marked hers, show it on the board, and have
   her report when she can't move it forward.

Each step is useful on its own and shows whether the next one is worth it.
