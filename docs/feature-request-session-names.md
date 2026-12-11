# Feature request: one session name across all apps

Status: proposal, not started. Source: research and an interview with the developer (2026-12-11).

## Problem

One session has up to five names today, depending on where you look:

| Where                                              | Name shown                              | Source                                                                                                       |
| -------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Claude Code, claude.ai, the Claude app, ListAgents | `main`, `bug/MTX-123-…`                 | `--name <branch>` from `resources/session-name.sh`, `/rename <branch>` typed into the PTY on a branch switch |
| claude-term tab                                    | folder (`claude-term`) or a manual name | `autoTabTitle`, right-click → Rename, saved in session.json                                                  |
| Companion app                                      | folder + branch                         | ignores the protocol's `title`                                                                               |
| Push notifications                                 | folder                                  | `companion/notifier.ts` (on purpose: privacy)                                                                |
| Claudia                                            | tab title, else folder                  | ai-face `lines.ts` `sessionName()`                                                                           |

What goes wrong:

- A manual `/rename` is lost on every restore: the namer adds `--name <branch>` to `--resume` too.
  A branch switch also overwrites it.
- A tab rename never reaches Claude, and a Claude `/rename` never reaches the tab.
- 40 of the last 110 sessions are named `main` or `master`: the name says nothing about the work.
- The typed `/rename` lands in the model's context, and quotes stay in the name.
- The branch → name rule exists twice (bash and `session-name.ts`).
- Nothing stops two sessions from writing in the same folder.

## Decisions

1. **Claude Code's session name is the source of truth.** It is saved with the session and
   follows it to claude.ai, the Claude app and ListAgents. Every other app shows it.
2. **The name says what the work is: 2–3 English words** (for example "Planning race"). The
   session's own Claude picks it from the ticket title, branch and prompt. The folder never goes
   in the name.
3. **Subtitle: ticket key and title** (`MTX-11635 Planning task information race`); without a
   ticket, the shortened branch (nothing on `main`).
4. **A new name comes when:** a ticket is picked up (`/pickup`, a board card, a branch with a new
   ticket key), the branch changes, the session gets its first prompt, or the work clearly
   changes (Claude judges this on each prompt).
5. **Renames are quiet.** Tab, phone and Claudia show the new name. Old names stay searchable as
   aliases.
6. **A manual name** (tab bar, phone, Claudia or `/rename`) survives topic shifts. New work (a new
   ticket) replaces it.
7. **Two sessions on one ticket** (a fix and its backport, a review): Claude names the role, for
   example "Planning race backport".
8. **Folder clash:** a second writing session in a folder that another live session uses (its
   cwd or an extra folder) is blocked. The choices: go to that session's tab, make a new
   worktree, or start read-only. Read-only is a trusted mark: nothing enforces it.
9. **Search** by name, alias, ticket key, ticket title and folder: in the ⌘K palette (live and
   ended sessions, which resume in a new tab), Claudia by voice, and the phone.

## How it works

### Setting the name

- The term-bridge mod registers a `SetSessionName(name)` tool.
- claude-term's UserPromptSubmit hook reply adds one line of `additionalContext`:
  - normally: `Session: Planning race (MTX-11635). Call SetSessionName only if this prompt starts clearly different work.`
  - after a new ticket, a branch switch or on the first prompt: ask Claude to name the session
    (2–3 English words, from the ticket title and the prompt).
- claude-term applies a name through `hookSpecificOutput.sessionTitle` in its next SessionStart
  or UserPromptSubmit reply. Nothing is typed into the PTY.
- Until Claude has taken it, the name claude-term holds is shown everywhere (one resolver in
  main: pending name, else session name without a " (N)" suffix, else manual tab title, else
  folder).
- On `resume`, the session keeps its name. On `clear`, the tab's name carries over.

### Reading the name back

- The statusline payload carries `session_name` (documented; check it on the installed version).
  Add it to `StatuslinePayload` and keep it on `TabStatus`.
- Attached tabs get no statusline: read their name from Claude Code's live session list
  (`<config dir>/sessions/<pid>.json`, matched by session id). This file is undocumented: keep
  the reader in one module.
- If the name differs from the last one claude-term set, the developer renamed it: mark it
  manual (decision 6). Store the last name claude-term set per tab, so this survives restarts.

### Session index

claude-term keeps one record per session id in userData: name, earlier names, ticket key and
title, branch, folders, last activity. The ⌘K palette, the hub (phone) and Claudia search it.
Ended sessions come from it too.

### Folder clash check

- On launch, resume, `/cd` and `/add-dir`: compare the folders with every live session, that is
  claude-term's own tabs plus Claude Code's live session list (cwd only for sessions started
  elsewhere).
- Blocking `/cd` and `/add-dir` needs the mod to stop a built-in command. If it can't, those two
  get a warning instead.
- The board's start menu already skips busy clones (`card-session.ts`); use the same check.

## Changes per repo

**claude-term**

- term-bridge mod: `SetSessionName` tool, posting to a new `/mod/name` request.
- `status-server.ts`: hook replies with the note and `sessionTitle`; `sessionName` from the
  statusline; manual/automatic tracking. Remove `queueRename`, `pendingRename`,
  `lastRenamedName` and the `/rename` injection in `ipc.ts`.
- `settings-overlay.ts`: remove `session-name.sh` and `--name`.
- Name resolver in main; `App.tsx` `renameTab` goes through it. Tab title = name, subtitle =
  ticket or branch (`tab-title.ts`). A tab without a session shows its folder.
- Session index; ⌘K search over it with resume for ended sessions.
- Folder clash check and its dialog; a read-only mark on the tab.
- `companion/hub.ts`: `title` from the resolver; new fields and frames (below).
- The five shortcut/help places in CLAUDE.md, if a key or command is added.

**claude-term-protocol** (0.16)

- `CompanionSession`: `title` documented as the session name; add `ticket: { key, title } | null`,
  `folders: string[]`, `aliases: string[]`, `readOnly?: boolean`.
- Device → host: `rename { tabId, name }` (1–200 characters), `findSessions { query }` with its
  answer, and resume of an ended session by id.
- Rebuild `dist/`, tag v0.16.0, raise the pin in claude-term (v0.15.0), the companion and ai-face
  (v0.13.0).

**claude-term-companion**

- List row and header: name; second line ticket, else branch.
- Search field (live and ended sessions); rename action.
- Push text stays the folder.

**ai-face (Claudia)**

- Her brain gets ticket, aliases and folders, so "switch to MTX-11635" and an old name both work.
- She says only the 2–3 word name.

## Open points

- Verify `session_name` in the statusline on the installed Claude Code version.
- Check whether `sessionTitle` from a hook also adds a "user named this session" note to the
  model's context.
- Check whether the mod can stop `/cd` and `/add-dir`.
- Sessions named `main`/`master` today get a real name on their next prompt.
