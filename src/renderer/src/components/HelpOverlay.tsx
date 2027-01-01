import { useState } from 'react'
import type { HelpSection } from '../../../shared/types'
import { useModalOverlay } from '../modal-overlay'

interface Props {
  section: HelpSection
  onClose: () => void
}

function Keys({ k, children }: { k: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="help-row">
      <span className="help-keys">
        {k.split(' ').map((part) => (
          <kbd key={part}>{part}</kbd>
        ))}
      </span>
      <span className="help-desc">{children}</span>
    </div>
  )
}

function HowTo(): React.JSX.Element {
  return (
    <div className="help-columns">
      <section>
        <h3>Tabs</h3>
        <Keys k="⌘T">New tab (home folder)</Keys>
        <Keys k="⌘O">New tab in a chosen folder</Keys>
        <Keys k="⌘W">Close tab</Keys>
        <Keys k="⌘1 …9">Jump to tab 1–9</Keys>
        <Keys k="⌘[ ⌘]">Previous / next tab</Keys>
        <Keys k="right-click">Tab menu: rename, move to a new or another window, close</Keys>
        <Keys k="drag">
          Reorder tabs — drag one off the bar to give it its own window, or onto another
          window&apos;s bar (a marker shows the gap it lands in)
        </Keys>
        <Keys k="⌘N">New window</Keys>
        <Keys k="⇧⌘N">Move the tab to a new window</Keys>
        <Keys k="⇧⌘M">Move the tab back to the main window</Keys>
        <Keys k="⌃`">Next terminal window (skips file windows)</Keys>
        <div className="help-note">
          A pulsing cyan dot and <code>▶ command</code> under the title mean the tab is still
          running something — a script in its shell, or background tasks a session left behind — so
          it isn&apos;t done even when idle.
        </div>
        <div className="help-note">
          A tab starts as a plain shell — run <code>claude</code> in it and the prompt box + status
          bar appear automatically.
        </div>
      </section>
      <section>
        <h3>Getting around</h3>
        <Keys k="⌘K">
          Command palette — fuzzy-jump to a tab, resume an ended session (by name, ticket or
          folder), recall a recent branch (Enter copies its name), or run an action
        </Keys>
        <Keys k="⌘K">
          Type a branch or ticket → <i>New session in a worktree on …</i>: a new tab in a fresh
          worktree of this repo (or <code>/ct-worktree</code> in a session)
        </Keys>
        <Keys k="⌘E">
          Mission control window — every tab at a glance; opens or comes to the front, from any
          window
        </Keys>
        <Keys k="⇧⌘E">
          Work board window — your open tickets, PRs and reviews; opens or comes to the front, from
          any window
        </Keys>
        <Keys k="⌘,">
          Settings — notifications, polling, integrations and the app&apos;s switches
        </Keys>
        <Keys k="⌘⇧A">Jump to the next tab waiting for input</Keys>
        <Keys k="⌘F">
          Find — the session&apos;s whole conversation (or its terminal screen); Enter / ⇧Enter or ↑
          ↓ walk the hits
        </Keys>
        <Keys k="⌘L">Focus the prompt box</Keys>
        <Keys k="⌘= ⌘-">Scale the whole window up or down — ⌘0 back to actual size</Keys>
        <Keys k="⌥Tab">Toggle focus between the prompt box and the terminal, either way</Keys>
        <Keys k="Esc">
          Goes to Claude Code (clear the line, twice to rewind); from the box it also moves focus to
          the terminal, so the second Esc lands there
        </Keys>
        <div className="help-note">
          A red <b>“N waiting”</b> pill appears in the tab bar when sessions are blocked on a
          permission prompt — click it to jump there.
        </div>
      </section>
      <section>
        <h3>Prompt box</h3>
        <Keys k="Enter">Send — ⇧Enter for a newline</Keys>
        <Keys k="/">Slash commands (Claude&apos;s + app commands like /ct-color, /ct-switch)</Keys>
        <Keys k="@">File mentions with fuzzy completion</Keys>
        <Keys k="↑ ↓">Prompt history</Keys>
        <Keys k="Tab">Run Claude&apos;s grayed-out suggestion</Keys>
        <Keys k="⇧Tab">Cycle the permission mode</Keys>
        <Keys k="⌃R ⌃O ⌃T ⌃B">
          Ctrl keys go to Claude Code (history search, transcript, todos, background) — except ⌃A ⌃E
          ⌃K ⌃H ⌃D ⌃F ⌃N ⌃P, which edit the box
        </Keys>
        <Keys k="⌥Tab">Hand focus to the terminal (and back again)</Keys>
        <Keys k="←">Agents overview (on an empty box)</Keys>
        <Keys k="⌘.">Spelling fixes for the underlined word under the cursor</Keys>
        <Keys k="⌃Space">
          In the file window&apos;s editor: suggestions with Claude&apos;s completion on top (Tab
          inserts it); with text selected, ✨ Edit selection with Claude
        </Keys>
        <div className="help-note">
          Drop files anywhere: they become @-mentions; images attach as compact chips.
        </div>
        <h3>Without the prompt box</h3>
        <Keys k="⌘← ⌘→">Line start / end, in the terminal</Keys>
        <Keys k="⌥← ⌥→">Word left / right</Keys>
        <Keys k="⌘⌫ ⌥⌫">Delete to line start / the word before</Keys>
        <Keys k="⌘Z">Undo</Keys>
        <Keys k="⇧Enter">Newline (Claude Code only)</Keys>
        <Keys k="⇧ + ← →">
          Select (with ⌥ by word, ⌘ to the line&apos;s end) — typing or ⌫ replaces it, ⌘C ⌘X copy
          and cut; ⇧↑ ⇧↓ stay Claude Code&apos;s effort keys
        </Keys>
        <div className="help-note">
          The default: you type straight into Claude Code, where these keys work as in a text field.
          Settings → <i>Type prompts in the prompt box</i>, or ⌘K → <i>Use the prompt box</i>, swaps
          in the box instead.
        </div>
      </section>
      <section>
        <h3>File window</h3>
        <Keys k="⇧⌘F">Find a file (⌘F too, outside the editor) — ↓ walks the results</Keys>
        <Keys k="⇧⌘F ⇧⌘F">
          In the box: switch to searching inside text files (the ≡ button too) — ↵ on a line opens
          it there
        </Keys>
        <Keys k="↑ ↓ → ←">
          Walk the rail — → opens a folder or steps in, ← closes it or steps out
        </Keys>
        <Keys k="a–z">Jump to the next name starting with what you type</Keys>
        <Keys k="↵">Open in the editor (and give it the keys)</Keys>
        <Keys k="Space">Quick Look the file — Space again or Esc closes it</Keys>
        <Keys k="⌘O">Open with the default app</Keys>
        <Keys k="⌘C ⌘V">Copy and paste files, Finder-style (paste only into project folders)</Keys>
        <Keys k="⌥⌘C">Copy the path</Keys>
        <Keys k="⌃Space">Context menu (right-click too) — includes Show in Finder</Keys>
        <Keys k="⌘L">Back to the file tree, where you left it</Keys>
        <Keys k="⌘P">To the editor (or the page, in View) without opening anything</Keys>
        <Keys k="⇧⌘P">Switch between View and Edit (markdown, images, HTML)</Keys>
        <Keys k="⌥⌘L">Select the open file in the tree</Keys>
      </section>
      <section>
        <h3>Work board</h3>
        <Keys k="↑ ↓ ← →">Pick a card (j k h l too) — Esc lets go</Keys>
        <Keys k="↵">Go to its tab, or open it</Keys>
        <Keys k="s">▶ session — ⇧S picks the clone, or a new worktree</Keys>
        <Keys k="m">Merge its approved, green PR</Keys>
        <Keys k="t">Move its ticket to where its PRs say</Keys>
        <Keys k="o">Open it in the browser</Keys>
        <Keys k="/">Filter — Esc clears it</Keys>
      </section>
      <section>
        <h3>Status bar</h3>
        <Keys k="click">
          Folder chip opens Finder — (+N) lists the session&apos;s other folders
        </Keys>
        <Keys k="right-click">
          Folder chip: open in WebStorm / VS Code / Finder / iTerm2 / new tab — an extra folder can
          also be removed from the tab
        </Keys>
        <Keys k="PRs">
          Click or right-click: open PRs of every workspace repo, grouped by folder — this
          branch&apos;s PR first, then the ones you opened (marked <b>mine</b>), then the newest
          others. Click opens, right-click: Open / Merge. The dot before it is this branch&apos;s
          PR: orange awaiting review, green approved, red changes requested, blue merged, grey no PR
          (✓ when ready to merge)
        </Keys>
        <Keys k="branch">
          Right-click the branch chip: every workspace repo&apos;s branches, the ones whose newest
          commit is yours marked <b>mine</b> — click switches that repo, right-click opens it on the
          remote
        </Keys>
        <Keys k="Jira">
          Right-click (Bitbucket repos): To Do tickets with the folder&apos;s labels (set them under{' '}
          <b>labels</b>) that are free or <b>mine</b>, in board order — click opens, right-click →
          Start Branch switches to or creates its branch, puts it on your name in Active and asks
          Claude for a first look
        </Keys>
        <Keys k="~N">
          Changed-file count opens the diff window — review this turn&apos;s changes, or undo them
        </Keys>
        <Keys k="links">Branch → repo · ticket → Jira · CI / Actions / Releases / Downloads</Keys>
        <Keys k="● CI">Dot on a CI link = live build state (green / red / pulsing)</Keys>
        <Keys k="Connections">
          Status bar chip — what claude-term does in Jira through Claude&apos;s own sign-in; pause
          or restart it there (also in ⌘K)
        </Keys>
        <Keys k="🕐">Activity hours (tab bar, top right) — engaged time per ticket</Keys>
        <Keys k="⌘K">
          Phones — pair or revoke… — companion access over Tailscale (palette only)
        </Keys>
      </section>
    </div>
  )
}

function Guide(): React.JSX.Element {
  return (
    <div className="help-guide">
      <section>
        <h3>Sessions that survive</h3>
        <p>
          Closing the app never loses a conversation. Tabs, their colors, titles, prompt drafts and
          history are persisted; on the next launch every tab is recreated and its Claude session
          resumed — even sessions that kept running as background agents are re-attached rather than
          restarted. A session revives in its own home folder, so conversations never get dragged
          into the wrong project. During an update, sessions that are working go on in the
          background and start their monitors again; one that waits for your answer can&apos;t, and
          you can restart later. <code>/ct-awake 19:00</code> keeps the Mac from sleeping until
          then, also across a restart (the display may still turn off and lock unless you tick{' '}
          <i>Keep the screen on too</i> in the clock, and closing the lid still sleeps). The little
          clock in the status bar shows until when; click it to pick another time, let the Mac
          sleep, or set times each day that keep it awake whenever claude-term runs then.
        </p>
      </section>
      <section>
        <h3>Session names</h3>
        <p>
          Every session has one name, held by Claude Code, so the tab, Claude Code, claude.ai, the
          phone and Claudia all say the same thing. The session picks 2–3 words for its work at its
          first prompt, when it picks up a ticket or changes branch, and when the work clearly
          changes; the ticket (else the branch) shows under it. Rename it from the tab&apos;s
          right-click menu or with <code>/rename</code>: your name stays until new work starts.
        </p>
        <p>
          A tab has the colour of its project, the same in all its checkouts and worktrees. Other
          work gets a random colour and is called <b>Work 1</b>, <b>Work 2</b>, … until its session
          has a name.
        </p>
      </section>
      <section>
        <h3>One writing session per folder</h3>
        <p>
          A session that starts where another one already writes waits: a dialog offers to go to
          that session&apos;s tab, to move the new one into a fresh worktree, or to start it
          read-only. A folder added with <code>/add-dir</code> that another session writes in waits
          too, until you use it read-only or drop it again with <code>/ct-remove-dir</code>. Until
          you choose, the session&apos;s prompts are held and the status bar shows{' '}
          <b>⚠ folder in use</b>; click it to choose. A read-only session runs in Manual mode only
          (a prompt in another mode is held) and everything it writes asks you. Claudia and the
          phone are told which session holds the folder instead of a dialog.
        </p>
        <p>
          Any other checkout, such as an extra folder from a project&apos;s settings, belongs to the
          first session that writes there, until that session ends or has left it clean and
          untouched for half an hour. Others can read it, but an edit or a shell command that writes
          there asks you first. What a script writes by itself goes unseen. A worktree nested inside
          a repo is a checkout of its own.
        </p>
      </section>
      <section>
        <h3>Several windows</h3>
        <p>
          ⌘N opens another terminal window. A tab moves with its session still running — ⇧⌘N to a
          new window, ⇧⌘M back to the main one (the oldest open window), through its right-click
          menu, or by dragging it off the tab bar: over another window&apos;s tab bar a marker shows
          the gap it will drop into, anywhere else it gets a window of its own. ⌃` steps through the
          terminal windows only. Closing a window that still has tabs asks whether to close them or
          move them to the main window; a window whose last tab leaves closes by itself. Every
          window and its tabs come back on the next launch. The Window menu holds two switches:{' '}
          <b>Tab Shortcuts Stay in Their Window</b> (turn it off and ⌘1–9 and ⌘[ ⌘] number every
          window&apos;s tabs, windows left to right, then top to bottom) and{' '}
          <b>Restore Window Positions</b> (turn it off when a window manager places them).
        </p>
      </section>
      <section>
        <h3>The prompt box</h3>
        <p>
          The box under the terminal is a full editor: multiline input, spell + grammar checking (
          <code>⌘.</code> on an underlined word lists fixes and “Add to dictionary”), and completion
          popups for <code>/</code> commands (Claude&apos;s own, your plugins, and app-local ones)
          and <code>@</code> file mentions fed by the project&apos;s git files. App commands run
          inside the app — <code>/ct-color orange</code> tints the tab (in a known project: all its
          tabs, <code>reset</code> goes back to its own colour), <code>/ct-switch</code> completes
          local branches (the session names its new work at the next prompt), <code>/ct-npm</code>{' '}
          lists the project&apos;s npm scripts (root + one folder deep) — Enter runs one, Tab fills{' '}
          <code>!npm run …</code> to add params — <code>/ct-add-file</code> completes folders and
          creates the file you name at the end (<code>/ct-add-file docs/plan.md</code>, any
          extension or none; folders in the path that don&apos;t exist yet are created once you
          confirm), opening it in the docs editor. <code>/ct-edit</code> opens any file there, also
          outside the project (<code>/ct-edit ~/.zshrc</code>, <code>file:line</code>
          lands on that line); it warns when a file isn&apos;t text, sends a <code>.log</code> to
          Loggy (<code>--editor</code> keeps it here), and leaves files over 20 MB to Loggy. All
          three reach the tab&apos;s added folders too: <code>/ct-switch</code> and{' '}
          <code>/ct-npm</code> list them as <code>repo:branch</code> / <code>repo:script</code>{' '}
          (type the folder name to narrow to it), and <code>/ct-add-file</code> offers each added
          folder as a starting point. And <code>/add-dir</code> completes directories —{' '}
          <code>/ct-remove-dir</code> takes one back out of the tab, completing the extra folders it
          currently has (the folder chip&apos;s right-click menu does the same). When Claude shows a
          grayed-out suggested next prompt in the terminal, <b>Tab</b> in the empty box runs it.
        </p>
        <p>
          The box is off by default: you type into Claude Code itself, where <code>⌘← ⌘→</code>,{' '}
          <code>⌥← ⌥→</code>, <code>⌘⌫ ⌥⌫</code>, <code>⌘Z</code> and <code>⇧Enter</code> work as in
          a text field, <code>⇧</code> with them selects, and pasting an image attaches it. Turn{' '}
          <i>Type prompts in the prompt box</i> on in Settings (or ⌘K → <i>Use the prompt box</i>)
          for the box and its extras: spell check and image chips. The app commands —{' '}
          <code>/ct-color</code>, <code>/ct-add-file</code>, <code>/ct-edit</code>,{' '}
          <code>/ct-switch</code>, <code>/ct-npm</code>, <code>/ct-remove-dir</code> — work in
          Claude Code too, with their completion, and <code>/ct-pickup</code> completes your tickets
          by key or title and starts on one as Start Branch does.{' '}
          <code>/ct-worktree &lt;branch|ticket&gt; [first prompt]</code> opens a new tab with a
          session in a fresh worktree of this repo, under <code>.worktrees/</code> next to it, in a
          numbered folder such as <code>next-4</code> together with its own copies of the extra
          folders from the project&apos;s settings (a finished one that nobody uses, else a new
          one): an existing branch is checked out, a new one starts from the default branch, and a
          ticket gets its branch and moves to Active. The tab shows that folder and branch from the
          start; in a plain terminal tab, type the branch or ticket in ⌘K instead. With Claudia
          paired, <code>/ct-claudia-status</code> has her say where this session is at,{' '}
          <code>/ct-claudia-waiting</code> which sessions are waiting for you, and{' '}
          <code>/ct-claudia-board</code> what on the Work board needs you. <code>/ct-quiet</code>{' '}
          has her say nothing, as in a meeting, until <code>/ct-quiet-no-more</code>, her 🤫 button
          or you tell her she can talk. <code>/ct-summon-claudia</code> starts her (
          <code>away</code> sends her off), as do <i>Summon Claudia</i> and <i>Send Claudia Away</i>{' '}
          in the app menu. <code>/ct-update</code> installs the newest claude-term; it restarts and
          your tabs reopen. <code>/ct-awake 19:00</code> (or <code>2h</code>) keeps the Mac awake
          until then, and <code>/ct-awake off</code> lets it sleep again, as does the status
          bar&apos;s keep-awake clock, which also holds the daily times; nothing else in the app
          holds it awake. All of the app&apos;s own commands start with <code>/ct-</code>, so Claude
          Code&apos;s commands never hide one.
        </p>
      </section>
      <section>
        <h3>Undoing a turn</h3>
        <p>
          Every prompt you send snapshots the repo first, so a turn can be undone as a unit. It
          costs nothing and leaves nothing behind: <code>git stash create</code> writes a commit
          object without touching your index or the stash list, and a ref under{' '}
          <code>refs/claude-term/</code> keeps it alive until the app quits, which deletes it again.
        </p>
        <p>
          Click the <b>~N</b> changed-file count in the status bar (or ⌘K → “Review this turn’s
          changes”) to open the diff window. <b>This turn</b> lists what the turn wrote — its{' '}
          <code>Edit</code>/<code>Write</code> calls, read from the transcript — <b>All</b> lists
          everything that differs from HEAD, and the dropdown next to the scope button walks further
          back, a step per turn, up to ten. <b>Revert</b> then puts exactly those files back to how
          they were when that turn started: files the turns created are deleted, files that were
          already untracked are left alone (their old text was never saved anywhere), and your own
          edits to any other file are untouched. It confirms with the file list first, and cannot be
          undone.
        </p>
        <p>
          Two limits worth knowing: restore points live only as long as the app runs, so a turn from
          before this launch says so instead of offering an undo, and only what Claude wrote through
          its edit tools is in a turn — files changed by a command it ran (an install, a codegen)
          show up under <b>All</b> and are yours to undo with git.
        </p>
      </section>
      <section>
        <h3>Focus follows the conversation</h3>
        <p>
          You rarely need to click: when a permission prompt or picker opens, the terminal takes
          focus so arrows + Enter work immediately; when the turn finishes, focus returns to the
          prompt box. <b>⌥Tab</b> hops between the two manually, in either direction, whenever the
          automatic rules leave focus somewhere you didn&apos;t want it. When several sessions run
          in parallel, the <b>“N waiting”</b> pill and <b>⌘⇧A</b> queue you through everything
          that&apos;s blocked.
        </p>
      </section>
      <section>
        <h3>Mission control</h3>
        <p>
          <b>⌘E</b>, from any window, opens a window with every tab of every terminal window at a
          glance (or brings it to the front; ⌘W closes it): activity and elapsed time, context
          usage, and per workspace repo the branch with its Jira status and topic (the ticket
          summary, else the PR title), the PR&apos;s review state and comment count, the build (with
          progress while it runs) and unpushed / behind counts — plus your last prompt (<b>asked</b>
          ) and a summary of Claude&apos;s latest reply (<b>latest</b>; long turns are compressed by
          the local Bonsai model when one is running — plain truncation otherwise). The header
          counts what needs you across all tabs, and a card with a failed build, requested changes
          or a question gets a red edge. Click a card to jump there — the window stays open, so it
          can sit beside your terminals at whatever size you give it, and it opens where you left it
          (also after a restart, if it was open). Click a chip to open the ticket, PR or build.
        </p>
        <p>
          A PR that is approved, green (or only waiting on an approval step) and has nothing
          uncommitted, unpushed or too far behind main reads <b>ready to merge</b> — with a button
          to move its ticket from Peer review to Deploy; with a failing e2e group it reads{' '}
          <b>E2E fails, merge anyway?</b> instead. Each e2e group on AWS Device Farm gets a chip on
          its repo&apos;s line (click it for the run), and a failed one gives the card a red edge. A
          branch with a PR that is many commits behind main gets an orange <b>rebase?</b> (the
          threshold is in Settings). A yellow ⚠ line flags a ticket lagging the branch: a PR open
          while the ticket is still Active, a merged PR whose ticket did not move on, or a Done
          ticket whose branch is still checked out — with a one-click move where there is an obvious
          next stage. Every move asks first. Above the cards, <b>Waiting on your review</b> lists
          other people&apos;s open PRs that name you as reviewer (Bitbucket repos you have open,
          plus a GitHub search), refreshed every 5 minutes.
        </p>
      </section>
      <section>
        <h3>Work board</h3>
        <p>
          <b>⇧⌘E</b> from any window (also Mission control&apos;s header or the ⌘K palette) opens it
          or brings it to the front: your open Jira tickets, PRs, reviews and GitHub issues with
          their builds, in lanes by whose move it is, with a tab per context (MendriX, Personal).
          The tickets come from AI Commander&apos;s local board when <code>mxam serve --board</code>{' '}
          runs, else from Jira. Lane and kind toggles are remembered, and PRs whose ticket you
          handed to someone else stay hidden unless <b>Handed off</b> is on; <b>/</b> focuses the
          filter and <b>Esc</b> clears it; the arrows (or <b>j k h l</b>) pick a card for the keys
          in the cheat sheet, and the lanes sort newest or most urgent first. A card with an open
          session shows it — click to go there. <b>merge</b> on an approved, green PR merges it
          after a confirmation and offers to move the ticket to Deploy; <b>→ Peer review</b> /{' '}
          <b>→ Deploy</b> fix a ticket that lags its PRs, and ⚠ flags an unmerged PR whose ticket
          already moved on. <b>▶ session</b> puts a local clone on the card&apos;s branch and
          resumes its last conversation or starts one about the card; the chip says which, and
          whether it takes over a clone&apos;s tab whose work is done. When that clone is busy, or
          on right-click, a menu shows every clone&apos;s state plus <b>New worktree</b>;{' '}
          <b>Worktrees</b> in the header lists them with their state, age and size, to remove one or
          all finished ones. Closing a tab in a finished worktree offers to remove it too.
        </p>
      </section>
      <section>
        <h3>Settings &amp; notifications</h3>
        <p>
          <b>⌘,</b> (also <b>claude-term → Settings…</b>) holds the app&apos;s switches. Changes
          apply at once. <b>Notifications</b> are macOS notifications for a PR approved, changes
          requested, new PR comments, a PR ready to merge or merged, a review request, a failed
          build, a build green again after a failure, a failed e2e test group, a Jira ticket moved
          by someone else, and (off by default) a session needing input while the app is in the
          background — each with its own switch, plus one for all of them, &quot;only in the
          background&quot; and sound. The first look at a branch only sets a baseline, and tabs
          sharing a branch raise one notification. Clicking one jumps to its tab. A session whose PR
          is merged outside it, by you in Bitbucket for example, is told so: it finishes what waited
          for that and says what is left. <b>Watch my open work in the background</b> (on by
          default) does the same for Work board items without a tab, sweeping every 5 minutes even
          while the board is closed; those open the PR or ticket. Also here: the Jira status lookup
          (off by default — without the Claude connection it reads the Jira token from the
          keychain), CI polling, the review list, the behind-main threshold, window and tab
          behaviour, keep-awake, spell check, volume, and which services have credentials — the Jira
          token connects here; the rest read tokens from your login shell when the app starts.
        </p>
      </section>
      <section>
        <h3>Status bar anatomy</h3>
        <p>
          Left to right: activity dot (busy timer, needs-input, idle), the tab&apos;s folder plus
          every other folder the session works in, git branch (ticket linked to Jira, branch to the
          repo) with a dot for the ticket&apos;s Jira status (hover it for the name; switch it on in
          Settings) and changed/ahead/behind counts, the model and its reasoning effort (click
          either to pick another — for this session only, while typing <code>/model name</code> or{' '}
          <code>/effort level</code> also makes it the default for new sessions), context usage
          (orange from 60%, red from 78%), and the 5-hour / 7-day rate-limit windows with
          time-to-reset — hover them for a burn forecast, and they turn orange early when the
          current pace hits 100% before the reset. On the right: plan / roadmap / docs / settings
          editor windows for the project, CI links (Jenkins for TMS repos, CircleCI, GitHub Actions)
          with a live build-state dot (and progress while building), <b>E2E</b> — the branch&apos;s
          AWS Device Farm test groups as one dot, progress and done-count, with each group in its
          dropdown (needs <code>AWS_ACCESS_KEY_ID</code> and <code>AWS_SECRET_ACCESS_KEY</code> in
          your shell; projects are matched by repo name, any checkout), the Jira to-do and open-PRs
          dropdowns (they open on a right-click, never on hover), Releases (GitHub) or Downloads (a
          Bitbucket repo with files there), <b>Connections</b>, notification volume, and the clock.
        </p>
      </section>
      <section>
        <h3>Connections</h3>
        <p>
          Jira is used with Claude Code&apos;s own Atlassian sign-in, through a hidden Claude
          session that starts with the first call. It may only look tickets and hours up, book
          hours, and move or assign a ticket, and no model sees the calls. The <b>Connections</b>{' '}
          chip in the status bar (or ⌘K) shows its state and every call: who asked, what for, and
          what came back (click a row). While it is paused or can&apos;t connect, the API token is
          used, if you connected one. A change that got no answer is never sent again: check Jira
          first.
        </p>
      </section>
      <section>
        <h3>Activity hours → Jira</h3>
        <p>
          A global hook logs engaged time per ticket while you work (idle gaps capped). Time goes to
          the ticket the work was for: the branch of the repo a tool touched, a ticket a Jira, PR or
          git call named (a lookup only for that turn), or the session&apos;s ticket in the
          ai-commander tracker; subagents count on their own. The 🕐 view aggregates it per day and
          per MTX ticket; book the suggested worklogs straight from the panel, through Claude&apos;s
          sign-in or a Jira API token — already-booked entries show a ✓. The suggested day total is
          the workday itself: only work checkouts count, short breaks are included, and parallel
          sessions count once. Booking a day <b>settles</b> it up to its last activity, whatever you
          booked it as, so 12h of tracked time booked as 8h leaves nothing to book — only work done
          after that window comes back as unbooked.
        </p>
      </section>
      <section>
        <h3>Answering prompts from your phone</h3>
        <p>
          A companion device can watch a session, answer its prompts, send new ones and close a tab
          (its worktree stays). It is reachable <b>only over Tailscale</b>: the server binds to the
          tailnet address and loopback and nothing else, so nothing on the local Wi-Fi can see it.
          Pairing is a deliberate act —<b>Phones — pair or revoke…</b> in ⌘K opens a panel with a QR
          carrying the address, port and a code good for two minutes and one device, and the phone
          proves it holds its own key before the host trusts it. The same panel lists what is
          enrolled and revokes any of it on the spot. No password or token is ever sent over the
          wire.
        </p>
        <p>
          It can also ask for a snapshot of a tab&apos;s terminal screen — the rows as they are
          right now, not a replay. The TUI redraws in place, so there is no byte stream worth
          sending and no scrollback behind it; the screen itself is the whole story.
        </p>
        <p>
          A device can follow a session&apos;s conversation as it happens. That comes from the
          transcript rather than the terminal — the TUI keeps no scrollback, so the terminal has no
          history to send — and it shares the parse ⌘F already does, so following a session costs
          almost nothing.
        </p>
        <p>
          When a session asks for permission, the request is <i>held open</i> while your phone
          decides — but Claude Code has already drawn its dialog in the terminal, so the prompt is
          always still answerable at the desk. Whichever side answers first wins and the other
          retracts. Nothing is ever auto-approved on your behalf: if no phone answers, the prompt
          simply waits in the terminal exactly as it would have anyway. Prompts are held whenever a
          phone is paired, so one that was away is handed everything still waiting when it
          reconnects. Questions wait as long as it takes; a permission still unanswered after nine
          and a half minutes (Claude Code gives up on it at ten) is asked again as an Allow/Deny
          question, and Allow runs that one call. A held prompt is handed back when the tab closes
          or the app quits.
        </p>
        <p>
          Answering with <b>allow and stop asking</b> writes a rule into the project&apos;s{' '}
          <code>.claude/settings.local.json</code>, the same file Claude Code&apos;s own “don&apos;t
          ask again” uses. Rules are only offered for shell commands, and never for one containing{' '}
          <code>&amp;&amp;</code>, a pipe or a subshell — a rule read off{' '}
          <code>mkdir a &amp;&amp; rm -rf b</code> would license the second half too.
        </p>
        <p>
          Phones are notified when a tab starts waiting, when a long turn finishes and when a
          session ends — but not while this app is focused, and not to a phone that already has that
          session open. What the notification says is deliberately vague: a title and the folder
          name. The command being asked about never leaves the tailnet, because a push travels
          through Apple to get there.
        </p>
        <p>
          A prompt sent from a phone is held while the session is showing a dialog, since anything
          typed then would answer the dialog instead; it goes in as soon as that clears. A session
          that is merely busy needs no such care — Claude Code queues typed input itself.
        </p>
      </section>
      <section>
        <h3>The file window</h3>
        <p>
          One detached window per tab holds everything the project has to read and edit. Its rail
          has one <b>Quick Access</b> header — the plan-mode plans Claude wrote, a{' '}
          <code>ROADMAP.md</code>, the project&apos;s other markdown and every Claude/config file
          that applies to it (global, project and local settings, MCP config …), each group
          collapsed until you open it — and below it a header per project folder (the tab&apos;s
          own, then each added directory; hover for the full path) with that folder&apos;s tree.
          Names are coloured the way WebStorm does: blue modified, green added, red not in git yet,
          olive ignored, brown excluded (<code>node_modules</code>, build output — listed, never
          searched); a folder holding a change is blue too. Drag the rail&apos;s edge to resize it.
          The <b>plan</b>, <b>roadmap</b>, <b>docs</b> and <b>settings</b> chips in the status bar
          all open that one window, each landing on its own group. The window opens on the search
          box: it narrows Quick Access and searches the whole project with it, so a file the rail
          doesn&apos;t list (a <code>notes</code> with no extension, a script) still turns up by
          name — <code>*</code> and <code>?</code> make the query a pattern (<code>*.md</code>,{' '}
          <code>plan*</code>). <code>⇧⌘F</code> again in the box, or the ≡ button next to it,
          searches inside the files instead: every text file (SVG, XML and JSON included; images,
          audio and other binaries skipped) is read in small chunks, so even a huge file costs no
          memory, and each matching line is listed under its file — ↵ or a click opens it with the
          match selected. The rail works from the keyboard like Finder: arrows walk it (→ and ← open
          and close a level), typing jumps to a name, ↵ opens the file here, Space Quick Looks it,{' '}
          <code>⌘O</code> opens it in its default app, <code>⌘C</code>/<code>⌘V</code> copy and
          paste files to and from Finder (a clash gets Finder&apos;s &quot;copy&quot; name), and{' '}
          <code>⌃Space</code> or a right-click opens the same actions as a menu with{' '}
          <b>Show in Finder</b>. <code>⌥⌘L</code> or the ◎ button selects the open file in its tree.
          <code>⌘L</code> jumps back to the tree and <code>⌘P</code> to the editor. Markdown opens
          rendered, with spell/grammar checking when you edit it; images open as images (SVG shows
          your unsaved edits too) and HTML can be viewed as a page — scripts never run.{' '}
          <code>⇧⌘P</code> or the View/Edit button switches; a file with nothing to show beyond its
          text opens straight in the editor, highlighted for its type (XML-like files such as SVG
          and project files read as XML). <code>⌘S</code> saves, a dot marks unsaved changes, and
          closing the window (or its tab) prompts first. A file changed outside the window (Claude
          editing it, a git checkout) refreshes on its own within a couple of seconds, cursor and
          scroll kept; with unsaved edits a bar asks instead — <b>Reload from disk</b> or{' '}
          <b>Keep mine</b>. In the editor, <code>⌃Space</code> asks Claude (Haiku, on your own login
          — it counts toward your plan&apos;s limits) for the text at the cursor: the top entry of
          the suggestion list reads
          <b>✨ Claude is thinking…</b> and becomes Claude&apos;s answer within about a second (a
          Claude process is kept warm while you edit). Tab or Enter inserts it; typing on drops it.
          Nothing is asked until you press <code>⌃Space</code>. With text selected,{' '}
          <code>⌃Space</code> asks what to change instead: type the instruction, Enter, and
          Claude&apos;s version opens as a diff over the editor — <code>⌘↵</code> applies it, Esc
          discards it, <b>Change instruction</b> tries again. Edits use Sonnet by default (Settings
          → Claude in the editor). <b>+ New file</b> creates one from here: the OS save dialog picks
          the folder and the name (starting next to the open file), and the new file opens in the
          editor ready to type in.
        </p>
      </section>
      <section>
        <h3>Updates</h3>
        <p>
          Updates download in the background (checked on launch and daily). An <b>⬆ Update</b> pill
          appears in the tab bar when one is ready — click to restart and install; the
          session-restore brings all tabs and conversations back. “Check for Updates…” lives in the
          app menu.
        </p>
      </section>
    </div>
  )
}

/** Help overlay (Help menu / ⌘/): Quick How-To cheat sheet + User Guide.
 *  App keys the element by `section`, so a menu pick re-mounts on the right tab. */
export function HelpOverlay({ section, onClose }: Props): React.JSX.Element {
  const [active, setActive] = useState<HelpSection>(section)
  const panelRef = useModalOverlay<HTMLDivElement>(onClose)

  return (
    <div className="activity-backdrop" onMouseDown={onClose}>
      <div
        ref={panelRef}
        tabIndex={-1}
        className="activity-panel help-panel"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="activity-head">
          <span className="activity-title">Help</span>
          <div className="activity-range">
            <button
              className={`range-btn ${active === 'howto' ? 'active' : ''}`}
              onClick={() => setActive('howto')}
            >
              Quick How-To
            </button>
            <button
              className={`range-btn ${active === 'guide' ? 'active' : ''}`}
              onClick={() => setActive('guide')}
            >
              User Guide
            </button>
          </div>
          <button className="help-close" onClick={onClose} title="Close (Esc)">
            ×
          </button>
        </div>
        <div className="help-body">{active === 'howto' ? <HowTo /> : <Guide />}</div>
      </div>
    </div>
  )
}
