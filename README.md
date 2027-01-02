# claude-term

A desktop terminal built around the [Claude Code](https://claude.com/claude-code) CLI.

Every tab is a **plain terminal**: your own login shell, used as normal. Run `claude` in it and
the tab grows a Claude UI — a multiline prompt box, a live status bar and side windows for files
and diffs. Quit `claude` and the UI disappears again. Your `~/.claude` config is never touched.

Built with Electron, xterm.js, node-pty and Monaco. Personal tool; the Jira, Bitbucket and Jenkins
integrations are tuned for MendriX work (MTX tickets).

- [Highlights](#highlights)
- [Install](#install)
- [Features](#features)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [How it works](#how-it-works)
- [Develop](#develop)
- [Where things are stored](#where-things-are-stored)

## Highlights

- **One input, Mac keys** — type straight into Claude Code with `⌘←`, `⌥←`, `⌘⌫`, `⌘Z` and
  shift-selection working as in a text field; or turn on the **prompt box**, a real editor with
  spell check, `/` and `@` completion and history.
- **Live status bar** — activity, branch and ticket, PR review, CI, context use and rate limits.
- **Mission control** (`⌘E`) — every tab and repo at a glance, with what needs you, in a window
  you can keep open beside your terminals.
- **Work board** (`⇧⌘E`) — your open Jira tickets, PRs, reviews and issues with their builds, in lanes by
  whose move it is, per context (MendriX / Personal).
- **Focus follows the conversation** — dialogs take the keyboard, finished turns hand it back.
- **Undo a turn** — every prompt snapshots the repo; revert exactly what a turn wrote.
- **File window** — plans, docs, config and the project tree, with Finder-style keys and a
  Monaco editor that can ask Claude to complete or rewrite text.
- **Sessions survive** — tabs, windows and Claude sessions come back after a restart.
- **Phone companion** — answer prompts, follow and close sessions from your phone, over Tailscale.

## Install

Download the latest build from
[Releases](https://github.com/RobCvdV/claude-term/releases/latest): a `.dmg` for macOS (Apple
silicon). Windows and Linux builds are paused. Packaged builds check for updates in the background
and offer to install them.

You need the `claude` CLI on your `PATH`.

### Steam Frame

`scripts/build-frame.sh` makes `dist/claude-term-<version>-steam-frame.tar.gz` (Linux arm64). On the
headset: install [Claude Code](https://claude.com/claude-code) and sign in, unpack the download and
run its `install.sh`. Everything goes in your home folder; run a newer one's `install.sh` to update.

In [Frametop](https://github.com/Frametop/frametop), a desktop for the Steam Frame, every project
gets a window of its own, floating around you with Claudia in the middle. A session opens in its
project's window, whoever starts it. Move a window and it stays there; **Window ▸ Arrange Windows
Around Me** puts them all back around where you look (`src/main/vr-room.ts`).
The Window menu also has the ⌘K palette (**Find, Open or Pair…**, where you pair Claudia), Mission
control and the Work board. Anywhere else on Linux the windows are ordinary ones.

## Features

### Tabs and windows

- `⌘T` opens a terminal in your home folder, `⌘O` in a folder you pick.
- A tab shows its session's name: 2–3 words the session picks for its work when it starts, picks
  up a ticket or changes branch, with the ticket (else the branch) underneath. The same name shows
  in Claude Code, claude.ai, the phone and Claudia. Rename it from the tab's right-click menu or
  with `/rename`; your name stays until new work starts. A plain terminal in a known project is
  named after its folder.
- A tab gets its project's colour by itself, the same in every checkout and worktree of that repo.
  Other work is called **Work 1**, **Work 2**, … until its session has a name, in a random colour.
  `/ct-color <name|#rrggbb|off|reset>` changes the colour of the whole project (kept as
  `projectColors` in the app's `app-settings.json`; the defaults are in
  `src/shared/project-colors.ts`), or of one tab and its folder for other work.
- One writing session per folder: a session that starts where another one writes waits until you
  go to that tab, move it into a new worktree, or start it read-only; an `/add-dir`'d folder another
  session writes in waits until you use it read-only or drop it (`/ct-remove-dir`). The status bar's
  **⚠ folder in use** asks again. Any other checkout a session writes in, such as an extra folder
  from the settings, is its own until it ends or has left it clean and untouched for half an hour:
  edits and shell commands that write there from another session ask you first (a script's own
  writes go unseen). A read-only session runs in Manual mode only and everything it writes asks you.
- The dot on a tab shows its state:

  | Dot          | Meaning                                                                              |
  | ------------ | ------------------------------------------------------------------------------------ |
  | hollow       | plain terminal                                                                       |
  | green        | Claude session, idle                                                                 |
  | orange       | Claude session, busy                                                                 |
  | yellow       | Claude session, needs input                                                          |
  | pulsing cyan | something still running outside a turn, or a scheduled wakeup (shown as `▶ command`) |

- Drag a tab to reorder it; `⌘1 …9` follow the new order.
- `⌘N` opens another window. Move a tab — with its session still running — with `⇧⌘N` (new
  window), `⇧⌘M` (back to the main window), its menu, or by dragging it to another window's tab
  bar. `` ⌃` `` steps through terminal windows.
- **Window ▸ Tab Shortcuts Stay in Their Window** (on by default) keeps `⌘1 …9` and `⌘[ ⌘]`
  per window. **Window ▸ Restore Window Positions** can be turned off if a window manager places
  windows for you.
- Wherever `claude` is started becomes the tab's home for that session (status bar, file tree,
  `@` completion, resume). A `/cd` inside the session never moves it.

### The prompt box

Off by default: you type straight into Claude Code, with the macOS editing keys and
shift-selection [below](#keyboard-shortcuts). Turn **Type prompts in the prompt box** on in
Settings (or ⌘K → **Use the prompt box**) for an editor under the terminal:

- `Enter` sends, `⇧Enter` adds a newline. Typing straight into the terminal still works.
- `/` completes slash commands: Claude Code's own, your commands, skills and plugins, and the
  app's own commands:

  | Command          | What it does                                                                    |
  | ---------------- | ------------------------------------------------------------------------------- |
  | `/ct-color`      | tint the tab, or its whole project (`/ct-color orange`)                         |
  | `/ct-switch`     | switch to a local branch; the session names its new work at the next prompt     |
  | `/ct-npm`        | list the project's npm scripts; `Enter` runs one, `Tab` lets you add args       |
  | `/ct-add-file`   | create a file (`/ct-add-file docs/plan.md`) and open it in the file window      |
  | `/ct-edit`       | open any file in the file window (`/ct-edit ~/.zshrc`); a `.log` opens in Loggy |
  | `/add-dir`       | add a folder to the session, completed one level at a time                      |
  | `/ct-remove-dir` | take an added folder back out of the tab                                        |
  | `/ct-spell`      | spelling languages, or grammar in the docs editor                               |
  | `/ct-update`     | update claude-term to its newest release; it restarts and your tabs reopen      |
  | `/ct-awake`      | keep the Mac awake until a time (`/ct-awake 19:00`, `2h`); `off` ends it        |

  `/ct-switch`, `/ct-npm` and `/ct-add-file` also reach the tab's added folders: branches and scripts
  there complete as `repo:branch` / `repo:script` (`/ct-switch mmxlib:main`), and `/ct-add-file`
  offers each added folder as a starting point.

  Without the box, `/ct-color`, `/ct-add-file`, `/ct-edit`, `/ct-switch`, `/ct-npm` and `/ct-remove-dir` are Claude Code
  slash commands (from the app's term-bridge mod), with the same argument completion. So is
  `/ct-pickup MTX-…`: it completes your open tickets and the folder's to-do list with their titles,
  then does what **Start Branch** in the Jira dropdown does. `/ct-worktree <branch|ticket> [first prompt]`
  opens a new tab with a session in a fresh worktree of this repo (see **Worktree sets** below,
  with `worktreeSetup` run first), so the tab shows that folder and branch from the start: an
  existing branch is checked out, a new one starts from the default branch, and a ticket gets its
  branch and moves to Active. `/ct-claudia-status`,
  `/ct-claudia-waiting` and `/ct-claudia-board` ask [Claudia](https://github.com/RobCvdV/ai-face),
  when she is paired, to tell you where this session is at, which sessions are waiting for
  you, or what on the Work board needs you. `/ct-quiet` has her say nothing until
  `/ct-quiet-no-more`, her 🤫 button or you tell her she can talk. `/ct-summon-claudia` starts her installed app
  (`away` sends her off), as do **Summon Claudia** and **Send Claudia Away** in the app
  menu; `CLAUDIA_DIR` runs her from a checkout instead.

- `@` completes project files (git files, untracked included). `@../`, `@/` and `@~/` browse
  one folder level at a time.
- `↑ ↓` walk your prompt history; `←` on an empty box opens Claude Code's agents overview.
- `Tab` on an empty box runs Claude's grayed-out suggested next prompt.
- Misspelled words get a muted underline; `⌘.` lists fixes and **Add to dictionary**.
- `⌃R ⌃O ⌃T ⌃B` go to Claude Code. The box keeps its own editing keys (`⌃A ⌃E ⌃K ⌃H ⌃D ⌃F ⌃N ⌃P`
  and `⌃Z`).

### Status bar

Left to right:

- **Activity** — busy (with a timer), needs input, or idle.
- **Folders** — the tab's folder plus every other folder the session works in.
- **Git** — branch (linked to the repo; the MTX ticket linked to Jira), a dot for the ticket's
  Jira status (opt-in in Settings), and changed / ahead / behind counts. Click `~N` to
  [undo a turn](#undo-a-turn).
- **Model** and reasoning effort — click either for a dropdown to switch. That changes
  this session only; typing `/model <name>` or `/effort <level>` also sets the default for new
  sessions.
- **Context** use — orange from 60%, red from 78%.
- **Rate limits** — 5-hour and 7-day windows with time to reset. Hover for a burn forecast;
  they turn orange early when the current pace runs out before the reset.
- **Editor windows** — `plan`, `roadmap`, `docs` and `settings` open the [file window](#file-window).
- **CI links** — Jenkins (TMS repos), CircleCI or GitHub Actions, with a live build dot and
  progress while building.
- **E2E** — the branch's AWS Device Farm runs (projects named after the repo), all test groups
  as one dot, progress and done-count; click for each group with its own bar, and open a run in
  AWS. Needs `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` in `~/.zshrc`.
- **PRs**, with a dot for the branch's review state: orange awaiting review, green approved,
  red changes requested, blue merged, grey no PR. The list puts this branch's PR first, then yours.
- **Jira**, **Releases** or **Downloads**, [Connections](#connections), notification volume, the
  keep-awake clock and the clock.
- **Keep-awake clock** — a small clock face whose hands point at the time the Mac is kept awake
  until, with that time beside it (dashed and empty while it may sleep). Click it for 1h / 2h / 4h,
  the next even hours, a time of your own, **Let it sleep now**, and the times each day that keep
  it awake by themselves: start claude-term inside one, or have it running when one begins, and
  it holds the Mac awake until that day's end time. Let it sleep inside one and it stays asleep
  until the next. The phone companion and Claudia show the same clock and can set it too.

The PR, Jira, branch and folder chips open a dropdown on a click or right-click (never on hover):

- **Branch** — every workspace repo's local branches, newest first, with yours marked **mine**.
  Click to switch (the session is told to re-read files); right-click opens it on
  Bitbucket/GitHub.
- **Jira** — in Bitbucket repos, the To Do tickets for that folder's labels that are unassigned or
  yours. **labels** in the dropdown sets them per folder (kept in
  `.claude/claude-term-settings.local.json`); without them the driver repos use built-in ones. Right-click → **Start Branch** creates or switches to the ticket's branch, assigns the
  ticket to you, moves it to Active and asks the session for a first look.

### Mission control

`⌘E`, from any window, opens (or brings to the front) a window with every tab of every terminal window: activity, elapsed time and context use, and per repo the branch, Jira
status, topic (ticket summary or PR title), PR review and comments, build state and unpushed /
behind counts — plus your last prompt and a summary of Claude's latest reply.

- Each card shows where the tab's work stands: **working**, **unfinished** (uncommitted, or
  commits in no PR), **in review** (PR open), **done** (merged and clean, so it may take new
  work) or **free** (no session); hover for why. Claudia sees the same.
- The header counts what needs you; a card with a failed build, requested changes or a question
  gets a red edge. Click a card to jump to its tab; the window stays open.
- The window keeps its size and place, and reopens on launch if it was open when you quit.
- **ready to merge** marks an approved, green PR with nothing unpushed, with a button to move its
  ticket from Peer review to Deploy. Failing e2e doesn't block it, but turns it into **E2E fails,
  merge anyway?**
- Each e2e test group gets a chip on its repo's line; a failed one gives the card a red edge.
- **rebase?** (orange) marks a PR'd branch far behind main; the threshold is in Settings.
- **⚠** flags a ticket lagging its branch, with a one-click move where the next stage is obvious.
  Every move asks first.
- **Waiting on your review** lists other people's open PRs that name you.

### Work board

`⇧⌘E`, from any window, opens it or brings it to the front (also Mission control's header or the ⌘K palette). It lists your open
work across Jira (assigned to you, minus Deploy / Beta / Done), Bitbucket (`mendrix`,
`mendrixmobile`) and GitHub, with each PR's build. A ticket's PRs join its card by branch name,
and a card with an open session shows it — click to go there. When AI Commander's local board
runs (`mxam serve --board`, port 5386 or `MX_LOCAL_HELPER_PORT`), the tickets and their status
come from it, and Mission control's ticket pills too; without it, from Jira.

- Tabs per context, lanes **Needs you / In progress / Waiting / To do**, and toggles to hide lanes
  or item kinds; the choice is remembered. **Handed off** (off by default) shows your PRs whose
  ticket is now on someone else's name.
- `/` focuses the filter (every word must match key, title, repo or status), `Esc` clears it.
- Lanes sort newest first or most urgent first (a waiting session, a warning, a red build,
  requested changes, a PR to merge).
- **merge** on an approved, green PR merges it (after a confirmation) and offers to move its
  ticket to Deploy. A ticket lagging its PRs gets **→ Peer review** / **→ Deploy**, and a PR whose
  ticket already moved on to Deploy, Beta or Done is flagged ⚠ as possibly missing changes.
- **▶ session** puts a local clone on the card's branch (a to-do ticket gets its branch and moves
  to Active) and resumes the branch's last conversation, telling it only what is new, or starts one
  asking Claude about the card. The chip says which (`↻ resume`, `▶ new`, `· idle tab` when it
  takes over a clone's tab whose work is done, `▶ choose…` when the usual clone is busy). A clone
  is busy while any session in it is not done or free (see Mission control). When Claudia starts
  one and every clone is busy, it gets a worktree of its own instead.
  Right-click shows every clone's state, plus **New worktree**, which checks the branch out under
  `.worktrees/` next to the repo (see **Worktree sets**) and first runs `worktreeSetup[<repo>]`
  (e.g. `npm ci`) in the tab when set. **Worktrees** in the header lists them with their state, age
  and size, to remove one, or all finished ones: everything in them is merged, or they hold no work.
  The newest finished set of a repo stays for the next work. Closing a tab in a finished worktree
  offers to remove it too.
- Builds, reviews and ticket moves on work without a tab notify like a tab's own, also while the
  board is closed (Settings → Watch my open work in the background).
- A session hears it when its PR is merged by someone else, such as you in Bitbucket or GitHub: it
  finishes what waited for that and says what is left.
- **Worktree sets**: a new worktree gets a numbered folder of its own, such as `.worktrees/next-4/`,
  holding the repo and a copy of every extra folder from its settings that is a git checkout, each
  at its origin's main. The session works in those copies, and is asked before it writes in a shared
  original. List them as `extraFolders` in the repo's `.claude/claude-term-settings.local.json`:
  from Claude Code's own `additionalDirectories` a worktree gets the originals as well. Notes go in
  the worktree's own ignored `research/`: they keep it from being removed or reused until something
  in it is merged, and then go with it. New work takes a finished set that no tab or session is in
  before a new one is made: all its folders go back to main first, and what git ignores
  (dependencies, builds) stays. Removing one removes the whole set, unless a folder in it has
  uncommitted changes or commits on no branch.
- Contexts live in `workContexts`, worktree setup commands in `worktreeSetup`, both in the app's
  `app-settings.json`.

### Focus follows the conversation

- A permission prompt or question picker gives the terminal the keyboard, so arrows and `Enter`
  work at once. A `/command` sent from the box does the same, for menus like `/model`.
- When the turn finishes, focus returns to the prompt box. So does `Esc` out of an overlay like
  `/usage` or `/config`.
- Switching tabs lands you in the box, or in the terminal if that tab has a dialog open.
- `⌥Tab` hops between box and terminal by hand. `⌘⇧A` (and the **N waiting** pill) walks
  through every tab that's waiting on you.

### Find in the conversation

`⌘F` searches the session's whole transcript — not just the visible screen, which is all the
terminal has, since Claude Code's TUI keeps no scrollback. Newest hit first, with who said it
and when. `+ tools` widens the search to tool calls, their output and thinking. The **screen**
chip switches back to a plain terminal search.

### Undo a turn

Every prompt you send snapshots the repo first (`git stash create`; your index and stash list are
untouched). Click `~N` in the status bar to open the diff window:

- **This turn** shows the files the turn's edit tools wrote; **All** shows everything that
  differs from HEAD. A dropdown steps back up to ten turns.
- **Revert** restores exactly those files: files the turn created are deleted, files that were
  already untracked are left alone, your own edits elsewhere are untouched. It confirms first.
- Restore points last as long as the app runs. Files changed by a command Claude ran (an install,
  codegen) show only under **All** — undo those with git.

### File window

One window per tab for everything the project has to read and edit.

- **Rail** — a **Quick Access** group (plans, `ROADMAP.md`, the project's markdown, config files)
  above a tree per project folder. Names use WebStorm's git colours, source files get a type
  badge, and the rail's width is draggable.
- **Search** — the box narrows Quick Access and finds any file under the project by name; `*`
  and `?` make it a pattern (`*.md`, `plan*`). The ≡ button (or `⇧⌘F` again in the box)
  searches inside text files instead — binaries are skipped — listing each matching line; opening
  one selects the match.
- **Keys like Finder** — arrows walk the tree, typing jumps to a name, `Space` Quick Looks,
  `⌘C`/`⌘V` copy and paste files with Finder (never overwriting). See the
  [shortcuts](#file-window-1).
- **View or Edit** — markdown renders, images show on a checkerboard, HTML renders sandboxed.
  Everything else opens in Monaco with highlighting for its type; JSON is validated.
- **Saving** — `⌘S`; a dot marks unsaved changes. Files changed on disk (by Claude, by git)
  reload within ~2 s, or offer **Reload from disk** / **Keep mine** if you have edits.
- **Claude in the editor** — `⌃Space` asks Claude (Haiku) for the text at the cursor; it appears
  as the top suggestion, and `Tab` inserts it. With a selection, `⌃Space` rewrites it from a
  one-line instruction, shown as a diff — `⌘↵` applies it. Both run on your own login and count
  against your plan.
- Files over 2 MB ask before opening. The config list is tunable via `config-file-patterns.json`
  in the rail.

### Branches, tickets and the palette

`⌘K` jumps to a tab (by name, folder, branch or ticket), **resumes an ended session** in a new tab
(by its name, an earlier name, its ticket or a folder), runs an app action, or **recalls a branch** you
worked on: every branch seen in any tab is remembered, and a repo's `git reflog` is mined the
first time it shows up — so typing `MTX-10302` finds a branch from weeks ago. `Enter` copies its
name. The last row, **New session in a worktree on …**, does what `/ct-worktree` does for the
active tab's repo, also from a plain terminal tab.

### Connections

claude-term uses Jira with Claude Code's own Atlassian sign-in (the plugin or the claude.ai
connector), through a hidden Claude session that starts with the first call. It may only run the
lookups and changes listed in `resources/mcp-relay/hooks/allowed.ts`, and no model sees them. The
**Connections** chip in the status bar (or the ⌘K palette) opens a window with its state, every call
with who asked and what came back, and **Pause** / **Restart**. While it is paused or can't connect,
the API token is used, if you connected one. A change that got no answer is never sent again.

### Activity hours → Jira

The 🕐 view (tab bar, top right) shows engaged time per day and per MTX ticket, logged by a hook
while you work. Time goes to the ticket the work was for: the branch of the repo a tool touched, a
ticket a Jira, PR or git call named (a lookup only for that turn), or the session's ticket in the
ai-commander tracker. Subagents count on their own. Book the suggested worklogs from the
panel, through Claude's sign-in or a Jira API token.

### Settings and notifications

`⌘,` holds the switches: macOS notifications (PR approved, changes requested, comments, ready to
merge, merged, review requested, build failed or fixed, ticket moved, needs input), the Jira status
lookup, CI polling, the review list, the behind-main threshold, window and tab behaviour,
keep-awake, spell check, volume, and which services have credentials. The Jira token connects here;
other tokens are read from your login shell.

### Sessions that survive

- Tabs, windows, colours, titles, prompt drafts and history are saved. On launch every tab comes
  back and its Claude session is resumed in its own folder — background agents are re-attached,
  not restarted. Sessions resume one at a time, a few seconds apart; the tab you open or type
  in goes first. A dev build (`npm run dev`) starts with one fresh tab instead.
- An update doesn't stop work: sessions that are working first move to the background, and the
  restarted app attaches their tabs again. Monitors can't move along, so each session starts its
  own again. A session that waits for your answer can't move; you can then restart later.
- `/ct-awake 19:00` (or `2h`), or the status bar's keep-awake clock, keeps the Mac from
  idle-sleeping until then, also across a restart; `/ct-awake off` ends it. The clock also sets
  daily times that keep it awake by themselves. The display can still turn off and lock, unless
  you tick **Keep the screen on too** in the clock. Closing the lid still sleeps.
- If the shell itself exits, the tab offers **New shell** or **Close tab**.

### Phone companion

The [claude-term companion](https://github.com/RobCvdV/claude-term-companion) app (iOS/Android)
lists the Mac's sessions, follows their conversations, answers their prompts and sends new ones.

- Reachable **only over Tailscale**; devices authenticate with an Ed25519 challenge, so no token
  or password ever crosses the wire.
- Pair with **⌘K → Phones — pair or revoke…**: a QR and a code, valid for two minutes and one
  device. The same panel revokes devices.
- Prompts are always still answerable in the terminal; whichever side answers first wins.
  Nothing is auto-approved.
- Paired phones get a push when a tab starts waiting, a long turn finishes or a session ends —
  with only the title and folder name in it.

The details are in [docs/companion.md](docs/companion.md).

## Keyboard shortcuts

`⌘/` shows the cheat sheet in the app.

### Tabs and windows

| Keys         | Action                               |
| ------------ | ------------------------------------ |
| `⌘T`         | New tab (home folder)                |
| `⌘O`         | New tab in a chosen folder           |
| `⌘W`         | Close tab                            |
| `⌘1 …9`      | Jump to tab 1–9                      |
| `⌘[ ⌘]`      | Previous / next tab                  |
| `⌘N`         | New window                           |
| `⇧⌘N`        | Move the tab to a new window         |
| `⇧⌘M`        | Move the tab back to the main window |
| `` ⌃` ``     | Next terminal window                 |
| `⌘K`         | Command palette                      |
| `⌘E`         | Mission control (from any window)    |
| `⇧⌘E`        | Work board (from any window)         |
| `⌘,`         | Settings                             |
| `⌘⇧A`        | Next tab waiting for input           |
| `⌘F`         | Find in the conversation             |
| `⌘= ⌘-` `⌘0` | Zoom in / out, actual size           |

### Prompt box

| Keys     | Action                                    |
| -------- | ----------------------------------------- |
| `Enter`  | Send                                      |
| `⇧Enter` | Newline                                   |
| `/` `@`  | Command and file completion               |
| `↑ ↓`    | Prompt history                            |
| `Tab`    | Run Claude's suggested prompt (empty box) |
| `←`      | Agents overview (empty box)               |
| `⇧Tab`   | Cycle the permission mode                 |
| `⌥Tab`   | Toggle focus between box and terminal     |
| `Esc`    | To Claude Code, and focus the terminal    |
| `⌘L`     | Focus the prompt box                      |
| `⌘.`     | Spelling fixes                            |

Without the prompt box, in the terminal:

| Keys        | Action                                                    |
| ----------- | --------------------------------------------------------- |
| `⌘←` `⌘→`   | Line start / end                                          |
| `⌥←` `⌥→`   | Word left / right                                         |
| `⌘⌫` `⌥⌫`   | Delete to line start / the word before                    |
| `⌘Z`        | Undo                                                      |
| `⇧Enter`    | Newline (Claude Code only)                                |
| `⇧` + those | Select; typing or `⌫` replaces it, `⌘C` `⌘X` copy and cut |

### Work board

| Keys                 | Action                                       |
| -------------------- | -------------------------------------------- |
| `↑ ↓ ← →`, `j k h l` | Pick a card; `Esc` lets go                   |
| `↵`                  | Go to its tab, or open it                    |
| `s` / `⇧S`           | ▶ session / pick the clone or a new worktree |
| `m`                  | Merge its approved, green PR                 |
| `t`                  | Move its ticket to where its PRs say         |
| `o`                  | Open it in the browser                       |
| `/`                  | Filter; `Esc` clears it                      |

### File window

| Keys        | Action                                                  |
| ----------- | ------------------------------------------------------- |
| `⇧⌘F`       | Find a file (`⌘F` too, outside the editor)              |
| `⇧⌘F` again | In the box: search inside text files (≡ button too)     |
| `↑ ↓ → ←`   | Move; open / close folders, step in / out               |
| `a`–`z`     | Jump to the next name starting with what you type       |
| `↵`         | Open in the editor                                      |
| `Space`     | Quick Look                                              |
| `⌘O`        | Open with the default app                               |
| `⌘C` `⌘V`   | Copy and paste files with Finder                        |
| `⌥⌘C`       | Copy the path                                           |
| `⌃Space`    | Context menu in the tree (right-click too)              |
| `⌘L` / `⌘P` | To the tree / to the editor                             |
| `⌥⌘L`       | Select the open file in the tree                        |
| `⇧⌘P`       | Switch between View and Edit                            |
| `⌘S`        | Save                                                    |
| `⌃Space`    | In the editor: Claude completion, or edit the selection |
| `⌘↵`        | Apply Claude's edit                                     |

## How it works

1. **Detection without touching your config.** Each tab's zsh gets a private `ZDOTDIR` whose
   `.zshrc` sources your real one, then defines a `claude` function that adds a `--settings`
   overlay. Other shells get a `PATH` shim instead.
2. **The overlay** routes Claude Code's `statusLine` and hooks to a local HTTP server in the app.
   `SessionStart` / `SessionEnd` show and hide the Claude UI; the other hooks drive activity,
   focus and the companion.
3. **Prompts** are written to the PTY as bracketed paste followed by `Enter`.
4. **The term-bridge mod** (`resources/term-bridge`, loaded with `--plugin-dir`) runs inside the
   session and reports who holds Claude Code's keyboard — a dialog, a menu or the prompt — so
   focus can follow it.

More detail, and the traps met along the way, in [docs/internals.md](docs/internals.md).

## Develop

```bash
npm install
npm run dev          # dev app with HMR and a main-process watch
npm test             # vitest
npm run typecheck && npm run lint
npm run build:mac    # packaged app via electron-builder (also build:win, build:linux)
```

| Variable                    | Effect                                                   |
| --------------------------- | -------------------------------------------------------- |
| `CLAUDE_TERM_DEFAULT_CWD`   | Open a tab in this folder on start (skips the picker)    |
| `CLAUDE_TERM_USER_DATA_DIR` | Use this profile folder                                  |
| `CLAUDE_TERM_DEBUG_PORT`    | Open a Chrome DevTools Protocol port                     |
| `CLAUDE_TERM_E2E=1`         | Include the end-to-end tests (needs the `claude` binary) |

- `scripts/dev-instance.sh` and `scripts/cdp.mjs` start an isolated dev instance and drive it
  over CDP — used to check UI changes in a real build.
- `scripts/release-local.sh` builds and publishes a release of `main` from this Mac, signed and
  notarized; `--build-only` publishes nothing. The version comes from the commit messages: `fix:` → patch, `feat:` → minor, `BREAKING CHANGE` → major.

## Where things are stored

Everything lives in the app's userData folder (`~/Library/Application Support/claude-term` on
macOS). Dev runs are **claude-term DEV**, with `claude-term-dev` as their data, so they never touch
your real tabs or Keychain entries.

| File                        | Contents                                              |
| --------------------------- | ----------------------------------------------------- |
| `session.json`              | Open windows, tabs and their sessions                 |
| `session-backups/`          | The last 20 versions of `session.json`                |
| `config-file-patterns.json` | Which config files the file window lists              |
| `companion-devices.json`    | Paired phones (public keys only)                      |
| `ui-bridge.log`             | Focus moves and term-bridge events                    |
| `companion.log`             | Every prompt held for a phone and what happened to it |

To recover lost tabs, quit the app and copy a file from `session-backups/` over `session.json`.
