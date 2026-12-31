import { Fragment, useEffect, useRef, useState } from 'react'
import type {
  BranchGroup,
  BranchPr,
  CiInfo,
  CiProvider,
  DocGroup,
  E2eRun,
  GitInfo,
  PrGroup,
  ProjectDocs,
  RateForecast,
  JiraTodoGroup,
  RepoDownloads,
  RepoStatus,
  TabId,
  TabStatus,
  TicketStatus,
  WindowForecast
} from '../../../shared/types'
import {
  actionsUrl,
  branchUrl,
  circleCiUrl,
  isTrunkBranch,
  jenkinsJobUrl,
  parseRemote,
  releasesUrl
} from '../../../shared/repo-links'
import { jiraLabelsFor, ticketUrl } from '../../../shared/jira-labels'
import { ConnectionsChip } from './ConnectionsChip'
import { VolumeControl } from './VolumeControl'
import { AwakeClock } from './AwakeClock'
import { useDismiss } from '../use-dismiss'
import {
  branchPrLabel,
  branchPrTone,
  ciLabel,
  e2eDot,
  e2eRunLabel,
  e2eTone,
  prReviewLabel,
  prTone,
  ticketTone
} from '../work-status'
import { readyToMerge, tooFarBehind } from '../../../shared/work-rules'
import { e2eSummary } from '../../../shared/e2e'
import { useAppSettings } from '../use-app-settings'
import { useNow } from '../use-now'
import { nameOf, statusFolders, type FolderChip } from '../../../shared/status-folders'
import { currentModelAlias, EFFORT_CHOICES, MODEL_CHOICES, type Choice } from '../model-choices'
import { EFFORT_MENU, MODEL_MENU, switchSession } from '../session-menu'

interface Props {
  status: TabStatus | null
  color?: string
  /** open the file window, landing on the group that was clicked */
  onOpenDocs: (group: DocGroup) => void
}

const TICKET_RE = /^([^/]*\/)?([A-Z]+-[0-9]+)(-.*)?$/

/** Colour class for a rate-limit percentage: dim <40, white ≥40, orange ≥60,
 *  red ≥80. `active=false` keeps it dim regardless (used to hold the weekly
 *  window quiet until its last 2 days). */
function limitClass(pct: number | undefined, active = true): string {
  if (pct == null || !active) return 'dim'
  if (pct >= 80) return 'rl-red'
  if (pct >= 60) return 'rl-orange'
  if (pct >= 40) return 'rl-white'
  return 'dim'
}

function ExternalLink({
  url,
  children,
  className,
  title
}: {
  url: string
  children: React.ReactNode
  className?: string
  title?: string
}): React.JSX.Element {
  return (
    <a
      href={url}
      className={className}
      title={title}
      onClick={(e) => {
        e.preventDefault()
        window.open(url)
      }}
    >
      {children}
    </a>
  )
}

/** Home folder + a "(+N)" badge; clicking or right-clicking the badge drops
 *  down the extra folders. Every entry opens in Finder; right-click shows the open-in
 *  menu, which for an `/add-dir`'d folder also offers to remove it from the tab.
 *  The dropdown is fixed-positioned because the status bar clips overflow. */
function FolderMenu({
  home,
  others,
  tabId
}: {
  home: FolderChip
  others: FolderChip[]
  tabId: TabId | undefined
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState({ left: 0, bottom: 0 })
  const anchor = useRef<HTMLSpanElement>(null)

  const show = (): void => {
    const r = anchor.current?.getBoundingClientRect()
    // bottom edge flush with the chip's top, so the pointer never leaves the
    // hover area on its way up into the list
    if (r) setPos({ left: r.left, bottom: window.innerHeight - r.top })
    setOpen(true)
  }
  useDismiss(open, anchor, () => setOpen(false))

  return (
    <span ref={anchor} className="folder-menu">
      <span
        className="folder folder-open"
        title={home.path}
        onClick={() => window.claudeTerm.openFolder(home.path)}
        onContextMenu={(e) => {
          e.preventDefault()
          window.claudeTerm.folderContextMenu(home.path)
        }}
      >
        {home.name}
      </span>
      {others.length > 0 && (
        <span
          className="folder-more"
          onClick={() => (open ? setOpen(false) : show())}
          onContextMenu={(e) => {
            e.preventDefault()
            show()
          }}
        >
          (+{others.length})
        </span>
      )}
      {open && others.length > 0 && (
        <div className="folder-dropdown" style={{ left: pos.left, bottom: pos.bottom }}>
          {others.map((f) => (
            <button
              key={f.path}
              title={f.path}
              onClick={() => {
                window.claudeTerm.openFolder(f.path)
                setOpen(false)
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                setOpen(false)
                window.claudeTerm.folderContextMenu(f.path, tabId)
              }}
            >
              {f.name}
            </button>
          ))}
        </div>
      )}
    </span>
  )
}

/** A status-bar chip that drops down a list of choices on click; picking one
 *  closes the list and hands the value to `onPick`. */
function ChoiceMenu({
  className,
  title,
  chip,
  choices,
  current,
  onPick
}: {
  className: string
  title: string
  chip: React.ReactNode
  choices: Choice[]
  current: string | null
  onPick: (value: string) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState({ left: 0, bottom: 0 })
  const anchor = useRef<HTMLSpanElement>(null)
  useDismiss(open, anchor, () => setOpen(false))

  const toggle = (): void => {
    if (open) return setOpen(false)
    const r = anchor.current?.getBoundingClientRect()
    if (r) setPos({ left: r.left, bottom: window.innerHeight - r.top })
    setOpen(true)
  }

  return (
    <span ref={anchor} className="choice-menu">
      <span className={`${className} choice-chip`} title={title} onClick={toggle}>
        {chip}
      </span>
      {open && (
        <div className="folder-dropdown" style={{ left: pos.left, bottom: pos.bottom }}>
          {choices.map((c) => (
            <button
              key={c.value}
              className={c.value === current ? 'choice-current' : undefined}
              onClick={() => {
                setOpen(false)
                onPick(c.value)
              }}
            >
              {c.label}
            </button>
          ))}
        </div>
      )}
    </span>
  )
}

/** Marks a row as the user's own — their PR, or a branch whose newest commit is
 *  theirs. Kept to a word: in a list of ten, "which of these are mine" is the
 *  question being asked. */
function Mine(): React.JSX.Element {
  return (
    <span className="pr-mine" title="yours">
      mine
    </span>
  )
}

/** A branch name with the ticket number highlighted, for the branch menu. */
function BranchLabel({ branch }: { branch: string }): React.JSX.Element {
  const m = TICKET_RE.exec(branch)
  if (!m) return <span className="pr-title">{branch}</span>
  return (
    <span className="pr-title">
      <span className="dim">{m[1] ?? ''}</span>
      <span className="ticket">{m[2]}</span>
      {m[3] ?? ''}
    </span>
  )
}

// 7: the magic/biblical super number — enough recall, no wall of branches
const BRANCHES_SHOWN = 7

/** The branch chip + dropdown of every workspace repo's local branches
 *  (most-recently-committed first, grouped under folder names with several
 *  repos), opened by right-clicking the chip. Click an entry to `git switch`
 *  that repo there — the session gets the same "branch switched" FYI as
 *  /ct-switch; right-click opens the branch on Bitbucket/GitHub. Fetched lazily
 *  on open, like the PR menu. */
function BranchMenu({
  tabId,
  cwd,
  chip,
  remoteByRoot
}: {
  tabId: TabId
  cwd: string
  chip: React.ReactNode
  remoteByRoot: Map<string, string>
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [groups, setGroups] = useState<BranchGroup[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [pos, setPos] = useState({ left: 0, bottom: 0 })
  const anchor = useRef<HTMLSpanElement>(null)

  const show = (): void => {
    const r = anchor.current?.getBoundingClientRect()
    if (r) setPos({ left: r.left, bottom: window.innerHeight - r.top })
    setOpen(true)
    setErr(null)
    void window.claudeTerm.listWorkspaceBranches(tabId).then(setGroups)
  }
  useDismiss(open, anchor, () => setOpen(false))

  const pick = async (root: string, branch: string): Promise<void> => {
    if (busy) return
    setBusy(branch)
    setErr(null)
    const res = await window.claudeTerm.switchBranch(tabId, branch, root)
    setBusy(null)
    if (!res.ok) {
      setErr(res.error || 'git switch failed')
      return
    }
    setOpen(false)
    // notify only (no /clear): let claude know its file view may be stale
    const where = root === cwd ? 'this repo' : `the repo at ${root}`
    window.claudeTerm.submitPrompt(
      tabId,
      `FYI: I switched ${where} to branch \`${branch}\`. Files you read earlier may have changed — re-read before editing.`,
      0
    )
  }

  const openRemote = (root: string, branch: string): void => {
    const remote = remoteByRoot.get(root)
    const repo = remote ? parseRemote(remote) : null
    if (repo) window.open(branchUrl(repo, branch))
  }

  const multi = (groups?.length ?? 0) > 1
  return (
    <span ref={anchor} className="branch-menu">
      <span
        onContextMenu={(e) => {
          e.preventDefault()
          show()
        }}
      >
        {chip}
      </span>
      {open && (
        <div className="pr-dropdown branch-dropdown" style={{ left: pos.left, bottom: pos.bottom }}>
          {err && <div className="pr-note branch-error">{err}</div>}
          {groups === null ? (
            <div className="pr-note">loading…</div>
          ) : groups.length === 0 ? (
            <div className="pr-note">no git repos</div>
          ) : (
            groups.map((g) => (
              <Fragment key={g.root}>
                {multi && (
                  <div className="pr-group" title={g.root}>
                    {nameOf(g.root)}
                  </div>
                )}
                {g.current && (
                  <button
                    className="pr-current"
                    title={`${g.current} — checked out in ${g.root}`}
                    onClick={() => setOpen(false)}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      openRemote(g.root, g.current!)
                    }}
                  >
                    <BranchLabel branch={g.current} />
                  </button>
                )}
                {g.branches.length === 0 && <div className="pr-note">no other branches</div>}
                {g.branches.slice(0, BRANCHES_SHOWN).map((b) => (
                  <button
                    key={b.name}
                    className={busy === b.name ? 'branch-busy' : undefined}
                    title={
                      `switch ${g.root} to ${b.name}` +
                      (b.mine ? ' — your own newest commit' : '') +
                      ' — right-click opens it on the remote'
                    }
                    onClick={() => void pick(g.root, b.name)}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      openRemote(g.root, b.name)
                    }}
                  >
                    <BranchLabel branch={b.name} />
                    {b.mine && <Mine />}
                  </button>
                ))}
                {g.branches.length > BRANCHES_SHOWN && (
                  <div className="pr-note">
                    +{g.branches.length - BRANCHES_SHOWN} more (/ct-switch)
                  </div>
                )}
              </Fragment>
            ))
          )}
        </div>
      )}
    </span>
  )
}

/** "PRs" link + dropdown of every workspace repo's open PRs (most recent 10
 *  each), opened by clicking or right-clicking the link. With several repos the entries are grouped under small folder-name
 *  titles. Click an entry to open it in the browser; right-click for
 *  Open/Merge. Fetched lazily on open, served from a main-process cache.
 *  Fixed-positioned like the folder dropdown because the status bar clips
 *  overflow. */
function PrMenu({
  tabId,
  prUrlByRoot,
  current,
  branchGit,
  ready,
  e2eFails
}: {
  tabId: TabId
  prUrlByRoot: Map<string, string | null>
  /** the tab's own branch PR, for the review dot */
  current: BranchPr | null
  /** the tab's own branch, for the dot: open PR review, merged, or none */
  branchGit: GitInfo | null
  /** approved, green and clean — the dot gets a check */
  ready: boolean
  /** an e2e group fails: still mergeable, but say so */
  e2eFails: boolean
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [groups, setGroups] = useState<PrGroup[] | null>(null)
  const [pos, setPos] = useState({ right: 0, bottom: 0 })
  const anchor = useRef<HTMLSpanElement>(null)

  const show = (): void => {
    const r = anchor.current?.getBoundingClientRect()
    if (r) setPos({ right: window.innerWidth - r.right, bottom: window.innerHeight - r.top })
    setOpen(true)
    void window.claudeTerm.listPrs(tabId).then(setGroups)
  }
  useDismiss(open, anchor, () => setOpen(false))

  const multi = (groups?.length ?? 0) > 1
  // trunk never has a PR of its own — no dot rather than a grey "no PR"
  const showDot = !!branchGit?.branch && !isTrunkBranch(branchGit.branch)
  return (
    <span ref={anchor} className="pr-menu">
      <span
        className="ext-link"
        title={
          showDot && branchGit
            ? `${branchPrLabel(branchGit)}${ready ? (e2eFails ? ' — ready, but E2E fails: merge anyway?' : ' — ready to merge') : ''}${current?.comments ? ` · ${current.comments} comments` : ''}`
            : undefined
        }
        onClick={() => (open ? setOpen(false) : show())}
        onContextMenu={(e) => {
          e.preventDefault()
          show()
        }}
      >
        {showDot && branchGit && (
          <span className={`ci-dot ${branchPrTone(branchGit)}`}>{ready ? '✓' : '●'}</span>
        )}
        PRs
      </span>
      {open && (
        <div className="pr-dropdown" style={{ right: pos.right, bottom: pos.bottom }}>
          {groups === null ? (
            <div className="pr-note">loading…</div>
          ) : groups.length === 0 || groups.every((g) => g.prs.length === 0) ? (
            <div className="pr-note">no open PRs</div>
          ) : (
            groups.map((g) => (
              <Fragment key={g.root}>
                {multi && (
                  <div className="pr-group" title={g.root}>
                    {nameOf(g.root)}
                  </div>
                )}
                {multi && g.prs.length === 0 && <div className="pr-note">no open PRs</div>}
                {g.prs.map((pr) => (
                  <button
                    key={pr.url}
                    className={pr.url === prUrlByRoot.get(g.root) ? 'pr-current' : undefined}
                    title={pr.title}
                    onClick={() => {
                      window.open(pr.url)
                      setOpen(false)
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      setOpen(false)
                      window.claudeTerm.prContextMenu(tabId, pr, g.root)
                    }}
                  >
                    <span className="pr-number">#{pr.number}</span>
                    <span className="pr-title">{pr.title}</span>
                    {current?.url === pr.url && (
                      <span className={`pr-review ${prTone(current)}`}>
                        {prReviewLabel(current)}
                      </span>
                    )}
                    {pr.mine && <Mine />}
                  </button>
                ))}
              </Fragment>
            ))
          )}
        </div>
      )}
    </span>
  )
}

/** "E2E" chip: every Device Farm test group of the tab as one dot, progress
 *  and done-count; click drops down each group, a row opens its run in AWS. */
function E2eMenu({ repos }: { repos: { name: string; runs: E2eRun[] }[] }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState({ right: 0, bottom: 0 })
  const anchor = useRef<HTMLSpanElement>(null)
  useDismiss(open, anchor, () => setOpen(false))
  const sum = e2eSummary(repos.flatMap((r) => r.runs))!
  const show = (): void => {
    const r = anchor.current?.getBoundingClientRect()
    if (r) setPos({ right: window.innerWidth - r.right, bottom: window.innerHeight - r.top })
    setOpen(true)
  }
  const title =
    sum.state === 'failed'
      ? `E2E failed: ${sum.failedGroups.join(', ')}`
      : `E2E ${sum.done}/${sum.total} groups done${sum.state === 'running' ? ` · ${sum.progress}%` : ''}`
  return (
    <span ref={anchor} className="pr-menu">
      <span
        className="ext-link"
        title={title}
        onClick={() => (open ? setOpen(false) : show())}
        onContextMenu={(e) => {
          e.preventDefault()
          show()
        }}
      >
        <span className={`ci-dot ${e2eDot(sum.state)}`}>●</span>
        E2E
        {sum.state === 'running' && <span className="ci-pct">{sum.progress}%</span>}
        <span className="e2e-count">
          {sum.done}/{sum.total}
        </span>
      </span>
      {open && (
        <div className="pr-dropdown e2e-dropdown" style={{ right: pos.right, bottom: pos.bottom }}>
          {repos.map((repo) => (
            <Fragment key={repo.name}>
              {repos.length > 1 && <div className="pr-group">{repo.name}</div>}
              {repo.runs.map((run) => (
                <button
                  key={run.url}
                  title={`${run.group}${run.build ? ` ${run.build}` : ''} — open the run in AWS Device Farm`}
                  onClick={() => {
                    window.open(run.url)
                    setOpen(false)
                  }}
                >
                  <span className={`ci-dot ${e2eDot(run.state)}`}>●</span>
                  <span className="pr-title">{run.group}</span>
                  {run.build && <span className="pr-number">{run.build}</span>}
                  <span className="e2e-bar">
                    <span
                      className={e2eTone(run.state)}
                      style={{
                        width: `${run.jobsTotal ? (run.jobsDone / run.jobsTotal) * 100 : 0}%`
                      }}
                    />
                  </span>
                  <span className={`pr-review ${e2eTone(run.state)}`}>{e2eRunLabel(run)}</span>
                </button>
              ))}
            </Fragment>
          ))}
        </div>
      )}
    </span>
  )
}

/** "Jira" link + dropdown of the to-do tickets (free or mine, board order) of
 *  every workspace repo that has Jira labels. Click opens the branch's ticket,
 *  or the list when there is none; right-click always opens the list. In the
 *  list, click opens a ticket and right-click offers Start Branch: switch to
 *  (or create) its branch, claim it in Jira, and hand the session the ticket. */
function JiraMenu({
  tabId,
  ticket,
  ticketState
}: {
  tabId: TabId
  /** ticket of the checked-out branch */
  ticket: string | null
  ticketState: TicketStatus | null
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [groups, setGroups] = useState<JiraTodoGroup[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  /** the folder whose labels are being edited, and the draft */
  const [editing, setEditing] = useState<{ root: string; text: string } | null>(null)
  const [pos, setPos] = useState({ right: 0, bottom: 0 })
  const anchor = useRef<HTMLSpanElement>(null)

  const show = (): void => {
    const r = anchor.current?.getBoundingClientRect()
    if (r) setPos({ right: window.innerWidth - r.right, bottom: window.innerHeight - r.top })
    setOpen(true)
    setEditing(null)
    if (!busy) setNote(null)
    void window.claudeTerm.jiraTodos(tabId).then(setGroups)
  }

  const saveLabels = async (root: string, text: string): Promise<void> => {
    const labels = text
      .split(',')
      .map((l) => l.trim())
      .filter(Boolean)
    const ok = await window.claudeTerm.setJiraLabels(tabId, root, labels)
    setEditing(null)
    if (!ok) setNote(`Could not write ${nameOf(root)}/.claude/claude-term-settings.local.json`)
    setGroups(await window.claudeTerm.jiraTodos(tabId))
  }
  useDismiss(open, anchor, () => setOpen(false))

  const start = async (root: string, key: string): Promise<void> => {
    if (busy) return
    setBusy(key)
    setNote(null)
    const res = await window.claudeTerm.jiraStart(tabId, root, key)
    setBusy(null)
    // reopened so a failure shows even if the list was closed meanwhile
    if (!res.ok) {
      setNote(res.error)
      setOpen(true)
      return
    }
    window.claudeTerm.submitPrompt(tabId, res.prompt, 0)
    if (res.warnings.length > 0) {
      setNote(`On ${res.branch}, but Jira: ${res.warnings.join('; ')}`)
      setOpen(true)
    } else {
      setOpen(false)
    }
  }

  const multi = (groups?.length ?? 0) > 1
  return (
    <span ref={anchor} className="pr-menu">
      <span
        className="ext-link"
        title={ticket ? `${ticket} — right-click for the to-do list` : 'To-do tickets'}
        onClick={() => {
          if (ticket) window.open(ticketUrl(ticket))
          else if (open) setOpen(false)
          else show()
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          show()
        }}
      >
        Jira
      </span>
      {open && (
        <div className="pr-dropdown jira-dropdown" style={{ right: pos.right, bottom: pos.bottom }}>
          {note && <div className="pr-note branch-error">{note}</div>}
          {busy && <div className="pr-note">starting {busy}…</div>}
          {ticket && (
            <button
              className="pr-current"
              title="ticket of the current branch"
              onClick={() => {
                window.open(ticketUrl(ticket))
                setOpen(false)
              }}
            >
              <span className="ticket">{ticket}</span>
              <span className="pr-title">{ticketState?.summary || 'current branch'}</span>
              {ticketState && (
                <span className={`ticket-status ${ticketTone(ticketState)}`}>
                  {ticketState.status}
                </span>
              )}
            </button>
          )}
          {groups === null ? (
            <div className="pr-note">loading…</div>
          ) : (
            groups.map((g) => (
              <Fragment key={g.root}>
                <div className="pr-group jira-labels" title={g.root}>
                  <span>
                    {multi ? `${nameOf(g.root)} · ` : ''}to do
                    {g.labels.length > 0 && ` · ${g.labels.join(', ')}`}
                  </span>
                  <button
                    title={
                      g.custom
                        ? 'Labels set for this folder — change them, or clear to use the built-in ones'
                        : 'Set the Jira labels this folder lists to-do tickets for'
                    }
                    onClick={() =>
                      setEditing(
                        editing?.root === g.root
                          ? null
                          : { root: g.root, text: g.custom ? g.labels.join(', ') : '' }
                      )
                    }
                  >
                    {g.labels.length ? 'labels' : 'set labels'}
                  </button>
                </div>
                {editing?.root === g.root && (
                  <input
                    className="jira-label-input"
                    autoFocus
                    value={editing.text}
                    placeholder={
                      g.labels.length && !g.custom
                        ? `${g.labels.join(', ')} (built-in) — comma-separated`
                        : 'Cordova, mmxlib — comma-separated'
                    }
                    onChange={(e) => setEditing({ root: g.root, text: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void saveLabels(g.root, editing.text)
                    }}
                  />
                )}
                {g.error && <div className="pr-note branch-error">{g.error}</div>}
                {!g.error && g.labels.length === 0 && editing?.root !== g.root && (
                  <div className="pr-note">no Jira labels for this folder yet</div>
                )}
                {!g.error && g.labels.length > 0 && g.todos.length === 0 && (
                  <div className="pr-note">nothing to do</div>
                )}
                {g.todos.map((t) => (
                  <button
                    key={t.key}
                    className={
                      busy === t.key ? 'branch-busy' : t.key === ticket ? 'pr-current' : undefined
                    }
                    title={`${t.summary}\n${[t.type, t.priority].filter(Boolean).join(' · ')} — right-click to start a branch`}
                    onClick={() => {
                      window.open(ticketUrl(t.key))
                      setOpen(false)
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      void window.claudeTerm.jiraTicketMenu(t.key).then((pick) => {
                        if (pick === 'start') void start(g.root, t.key)
                      })
                    }}
                  >
                    <span className="ticket">{t.key}</span>
                    <span className="pr-title">{t.summary}</span>
                    {t.mine && <Mine />}
                  </button>
                ))}
                {g.searchUrl && (
                  <button className="jira-more" onClick={() => window.open(g.searchUrl)}>
                    open in Jira ↗
                  </button>
                )}
              </Fragment>
            ))
          )}
        </div>
      )}
    </span>
  )
}

/** The one CI link an extra workspace repo gets, mirroring the poller's
 *  provider priority (jenkins → actions → circleci). */
function extraCiLink(r: RepoStatus): { url: string; provider: CiProvider; label: string } | null {
  const branch = r.git.branch
  if (!branch) return null
  const jenkins = jenkinsJobUrl(r.root.split('/').filter(Boolean).pop() ?? '', branch)
  if (jenkins) return { url: jenkins, provider: 'jenkins', label: 'Jenkins' }
  const repo = r.git.remoteUrl ? parseRemote(r.git.remoteUrl) : null
  const actions = repo && r.git.hasWorkflows ? actionsUrl(repo, branch) : null
  if (actions) return { url: actions, provider: 'actions', label: 'Actions' }
  const circle = repo ? circleCiUrl(repo, branch) : null
  if (circle) return { url: circle, provider: 'circleci', label: 'CircleCI' }
  return null
}

/** Live-CI dot shown inside a CI link when the poller knows this provider. */
function CiDot({ ci, provider }: { ci: CiInfo | null; provider: CiProvider }): React.ReactNode {
  if (!ci || ci.provider !== provider) return null
  return <span className={`ci-dot ci-${ci.state}`}>●</span>
}

/** "45%" behind a CI link while its build runs. */
function CiPct({ ci, provider }: { ci: CiInfo | null; provider: CiProvider }): React.ReactNode {
  if (ci?.provider !== provider || ci.state !== 'running' || ci.progress == null) return null
  return <span className="ci-pct">{ci.progress}%</span>
}

function ciTitle(ci: CiInfo | null, provider: CiProvider, noun: string): string | undefined {
  if (ci?.provider !== provider) return undefined
  return `${noun} ${ci.detail ? `${ci.detail} ` : ''}${ciLabel(ci)}`
}

/** "~14:32" within a day, "~Wed 14:32" beyond. */
function fmtEta(hitsAtSec: number, now: number): string {
  const d = new Date(hitsAtSec * 1000)
  const time = d.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' })
  if (hitsAtSec * 1000 - now < 22 * 3600 * 1000) return `~${time}`
  return `~${d.toLocaleDateString('en', { weekday: 'short' })} ${time}`
}

/** Tooltip suffix for a rate-limit window's burn forecast. */
function forecastNote(f: WindowForecast | undefined, now: number): string {
  if (!f?.hitsAt) return ''
  return ` — at this pace 100% ${fmtEta(f.hitsAt, now)}${f.beforeReset ? ', before reset' : ''}`
}

function fmtCountdown(resetsAt: number, now: number): string {
  const secs = Math.max(0, Math.floor(resetsAt - now / 1000))
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  return h > 0 ? `${h}h${String(m).padStart(2, '0')}` : `${m}m`
}

function fmtElapsed(sinceMs: number, now: number): string {
  const secs = Math.max(0, Math.floor((now - sinceMs) / 1000))
  const m = Math.floor(secs / 60)
  const s = secs % 60
  return m > 0 ? `${m}m${String(s).padStart(2, '0')}s` : `${s}s`
}

export function StatusBar({ status, color, onOpenDocs }: Props): React.JSX.Element {
  const now = useNow()

  const settings = useAppSettings()
  const payload = status?.payload
  const git = status?.git
  // The tab's home folder (status.cwd — never moved by the session itself).
  // Every other place the session works in — a /cd move, added dirs — folds
  // into the "(+N)" dropdown (see status-folders).
  const cwd = status?.cwd
  const { home, others } = statusFolders(status)

  // plan/roadmap/docs available for this tab's project — drives the labels below.
  // Re-fetched on activity changes too, so a plan or docs written mid-session
  // (a turn ends → activity flips) show up without needing a tab switch.
  const [docs, setDocs] = useState<ProjectDocs | null>(null)
  const tabId = status?.tabId
  const activityKey = status?.activity
  useEffect(() => {
    if (!tabId) return
    let live = true
    window.claudeTerm.listDocs(tabId).then((d) => {
      if (live) setDocs(d)
    })
    return () => {
      live = false
    }
  }, [tabId, cwd, activityKey])

  // branch display with MTX ticket highlight + Bitbucket/GitHub link
  const repo = git?.remoteUrl ? parseRemote(git.remoteUrl) : null
  let branchEl: React.JSX.Element | null = null
  let ticket: string | null = null
  if (git?.branch) {
    const match = TICKET_RE.exec(git.branch)
    let inner: React.ReactNode = <span className="dim">{git.branch}</span>
    if (match) {
      ticket = match[2]
      inner = (
        <>
          <span className="dim">{match[1] ?? ''}</span>
          <span className="ticket">{match[2]}</span>
          <span className="branch-desc">{match[3] ?? ''}</span>
        </>
      )
    }
    branchEl = repo ? (
      <ExternalLink url={branchUrl(repo, git.branch)} className="branch-link">
        {inner}
      </ExternalLink>
    ) : (
      <span>{inner}</span>
    )
  }

  // CI / PR links for the current branch. The PR one only appears once the main
  // process has actually found an open PR (Bitbucket API / `gh`).
  const circleci = repo && git?.branch ? circleCiUrl(repo, git.branch) : null
  const actions = repo && git?.branch && git.hasWorkflows ? actionsUrl(repo, git.branch) : null
  const releases = repo ? releasesUrl(repo) : null

  // Bitbucket's stand-in for Releases; only shown once the repo has files there
  const remoteUrl = git?.remoteUrl
  const downloadsKey = tabId && remoteUrl ? `${tabId}|${remoteUrl}` : null
  // keyed, so a tab or remote switch never shows the previous repo's link
  const [fetched, setFetched] = useState<{ key: string; value: RepoDownloads | null } | null>(null)
  const downloads = fetched && fetched.key === downloadsKey ? fetched.value : null
  useEffect(() => {
    if (!tabId || !downloadsKey) return
    let live = true
    void window.claudeTerm.repoDownloads(tabId).then((value) => {
      if (live) setFetched({ key: downloadsKey, value })
    })
    return () => {
      live = false
    }
  }, [tabId, downloadsKey])

  const usedPct = payload?.context_window?.used_percentage
  const ctxClass =
    usedPct == null ? '' : usedPct >= 78 ? 'ctx-red' : usedPct >= 60 ? 'ctx-orange' : ''

  const activity = status?.activity ?? 'starting'
  const activityEl =
    activity === 'busy' ? (
      <span className="activity busy">
        ● working{status?.busySince ? ` ${fmtElapsed(status.busySince, now)}` : ''}
      </span>
    ) : activity === 'needs-attention' ? (
      <span className="activity attention">● needs input</span>
    ) : activity === 'exited' || activity === 'ended' ? (
      <span className="activity exited">● {activity}</span>
    ) : activity === 'starting' ? (
      <span className="activity dim">● starting…</span>
    ) : (
      <span className="activity idle">● idle</span>
    )

  const jenkins = cwd && git?.branch ? jenkinsJobUrl(cwd.split('/').pop() ?? '', git.branch) : null
  const ci = status?.ci ?? null
  const extraRepos = status?.extraRepos ?? []
  const e2eRepos = [
    { name: nameOf(status?.cwd ?? ''), runs: status?.e2e ?? [] },
    ...extraRepos.map((r) => ({ name: nameOf(r.root), runs: r.e2e ?? [] }))
  ].filter((r) => r.runs.length)
  // current-branch PR per workspace repo, for the dropdown's bold highlight
  const prUrlByRoot = new Map<string, string | null>([
    ...(cwd ? [[cwd, git?.prUrl ?? null] as const] : []),
    ...extraRepos.map((r) => [r.root, r.git.prUrl] as const)
  ])
  // a Bitbucket repo (where labels can be set) or one with built-in labels
  // turns the Jira link into the to-do menu
  const hasTodos = [
    ...(cwd ? [{ root: cwd, remoteUrl: git?.remoteUrl }] : []),
    ...extraRepos.map((r) => ({ root: r.root, remoteUrl: r.git.remoteUrl }))
  ].some(({ root, remoteUrl }) => {
    const remote = remoteUrl ? parseRemote(remoteUrl) : null
    return remote?.host === 'bitbucket' || !!jiraLabelsFor(remote?.repo || nameOf(root))
  })
  // remote per workspace repo, for the branch menu's right-click open
  const remoteByRoot = new Map<string, string>([
    ...(cwd && git?.remoteUrl ? [[cwd, git.remoteUrl] as const] : []),
    ...extraRepos.filter((r) => r.git.remoteUrl).map((r) => [r.root, r.git.remoteUrl] as const)
  ])

  const behindFlag = !!git && tooFarBehind(git, settings.behindThreshold)

  const rl5 = payload?.rate_limits?.five_hour
  const rl7 = payload?.rate_limits?.seven_day
  // Colour the weekly window only in its last 2 days (before reset); stay dim
  // otherwise so normal weekly burn doesn't read as alarming.
  const rl7Near = rl7?.resets_at != null && rl7.resets_at - now / 1000 <= 2 * 24 * 3600

  // burn forecast for the tooltips; refreshed when the used percentages move
  const [forecast, setForecast] = useState<RateForecast | null>(null)
  const pct5 = rl5?.used_percentage
  const pct7 = rl7?.used_percentage
  useEffect(() => {
    if (pct5 == null && pct7 == null) return
    let live = true
    void window.claudeTerm.rateForecast().then((f) => {
      if (live) setForecast(f)
    })
    return () => {
      live = false
    }
  }, [pct5, pct7])
  // projected to hit 100% before its reset → turn orange early (red still wins)
  const warn5 = forecast?.fiveHour.beforeReset && (pct5 ?? 0) < 80
  const warn7 = forecast?.sevenDay.beforeReset && (pct7 ?? 0) < 80

  // Session cost is only meaningful when paying per token. We can't tell
  // subscription-vs-API from the statusline payload, so fall back to: show cost
  // only for non-Claude models (e.g. DeepSeek), which are always API-metered.
  const modelTag = (payload?.model?.id || payload?.model?.display_name || '').toLowerCase()
  const externalModel = modelTag.length > 0 && !modelTag.includes('claude')
  const showCost = externalModel && payload?.cost?.total_cost_usd != null

  return (
    <div className="status-bar" style={color ? { borderTopColor: color } : undefined}>
      {activityEl}
      {home && <FolderMenu home={home} others={others} tabId={tabId} />}
      {branchEl &&
        (tabId && cwd ? (
          <BranchMenu tabId={tabId} cwd={cwd} chip={branchEl} remoteByRoot={remoteByRoot} />
        ) : (
          branchEl
        ))}
      {git?.ticket && (
        <span
          className={`ci-dot ticket-dot ${ticketTone(git.ticket)}`}
          title={`${git.ticket.key} — ${git.ticket.status}\n${git.ticket.summary}${git.ticket.assignee ? `\n${git.ticket.assignee}` : ''}`}
        >
          ●
        </span>
      )}
      {status?.claudeActive && status.folderClash && tabId && (
        <button
          className="stat-link tone-orange"
          onClick={() => window.claudeTerm.offerFolderClash(tabId)}
          title={`“${status.folderClash.name}” already writes in ${status.folderClash.folder}: this session's prompts wait. Click to choose.`}
        >
          ⚠ folder in use
        </button>
      )}
      {status?.claudeActive && status.readOnly && (
        <span
          className="dim"
          title="Read-only beside a session that writes in this folder: Manual mode only, and every file edit asks you. Shell commands you allowed still run."
        >
          read-only
        </span>
      )}
      {git && (
        <span className="git-stats">
          {/* the changed count is the way into the diff — it is what you are
              looking at when you want to know what just happened */}
          {git.changed > 0 && (
            <button
              className="stat-changed stat-link"
              onClick={() => onOpenDocs('diff')}
              title="Review what changed since the last commit"
            >
              ~{git.changed}
            </button>
          )}
          {git.unpushed > 0 && <span className="stat-ahead">↑{git.unpushed}</span>}
          {git.behind > 0 && (
            <span
              className={behindFlag ? 'tone-orange' : 'stat-behind'}
              title={behindFlag ? 'far behind main — rebase before review' : undefined}
            >
              ↓{git.behind}
            </span>
          )}
        </span>
      )}
      {payload?.cost &&
        (payload.cost.total_lines_added ?? 0) + (payload.cost.total_lines_removed ?? 0) > 0 && (
          <span className="dim">
            +{payload.cost.total_lines_added ?? 0}/−{payload.cost.total_lines_removed ?? 0}
          </span>
        )}
      {payload?.model?.display_name &&
        (tabId ? (
          <span className="model">
            <ChoiceMenu
              className="model"
              title="Switch model for this session only"
              chip={payload.model.display_name}
              choices={MODEL_CHOICES}
              current={currentModelAlias(payload.model.id)}
              onPick={(v) => void switchSession(tabId, MODEL_MENU, v)}
            />
            {payload.effort?.level && (
              <>
                {' ('}
                <ChoiceMenu
                  className="model"
                  title="Set effort level for this session only"
                  chip={payload.effort.level}
                  choices={EFFORT_CHOICES}
                  current={payload.effort.level}
                  onPick={(v) => void switchSession(tabId, EFFORT_MENU, v)}
                />
                {')'}
              </>
            )}
          </span>
        ) : (
          <span className="model">
            {payload.model.display_name}
            {payload.effort?.level ? ` (${payload.effort.level})` : ''}
          </span>
        ))}
      {usedPct != null && <span className={`ctx ${ctxClass}`}>{usedPct}%</span>}
      {showCost && <span className="dim">${payload!.cost!.total_cost_usd!.toFixed(2)}</span>}
      {rl5?.used_percentage != null && rl5.resets_at != null && (
        <span
          className={warn5 ? 'rl-orange' : limitClass(rl5.used_percentage)}
          title={`5-hour rate limit window${forecastNote(forecast?.fiveHour, now)}`}
        >
          5h {Math.round(rl5.used_percentage)}% ({fmtCountdown(rl5.resets_at, now)})
        </span>
      )}
      {rl7?.used_percentage != null && (
        <span
          className={warn7 ? 'rl-orange' : limitClass(rl7.used_percentage, rl7Near)}
          title={`7-day rate limit window${forecastNote(forecast?.sevenDay, now)}`}
        >
          7d {Math.round(rl7.used_percentage)}%
        </span>
      )}
      <span className="spacer" />
      {docs && docs.plans.length > 0 && (
        <button
          className="doc-link"
          onClick={() => onOpenDocs('plan')}
          title="Plan-mode plans for this project"
        >
          plan
        </button>
      )}
      {docs?.roadmap && (
        <button className="doc-link" onClick={() => onOpenDocs('roadmap')} title="Project roadmap">
          roadmap
        </button>
      )}
      {docs && docs.sections.length > 0 && (
        <button className="doc-link" onClick={() => onOpenDocs('docs')} title="Project docs">
          docs {docs.sections.reduce((n, s) => n + s.entries.length, 0)}
        </button>
      )}
      {/* No count here, unlike docs: counting config files means stating every
          match, and this re-renders on every status update. */}
      <button
        className="doc-link"
        onClick={() => onOpenDocs('settings')}
        title="Configuration &amp; settings files for this project"
      >
        settings
      </button>
      {hasTodos && tabId ? (
        <JiraMenu tabId={tabId} ticket={ticket} ticketState={git?.ticket ?? null} />
      ) : (
        ticket && (
          <ExternalLink url={ticketUrl(ticket)} className="ext-link">
            Jira
          </ExternalLink>
        )
      )}
      {jenkins && (
        <ExternalLink url={jenkins} className="ext-link" title={ciTitle(ci, 'jenkins', 'build')}>
          <CiDot ci={ci} provider="jenkins" />
          Jenkins
          <CiPct ci={ci} provider="jenkins" />
        </ExternalLink>
      )}
      {circleci && (
        <ExternalLink
          url={circleci}
          className="ext-link"
          title={ciTitle(ci, 'circleci', 'pipeline')}
        >
          <CiDot ci={ci} provider="circleci" />
          CircleCI
          <CiPct ci={ci} provider="circleci" />
        </ExternalLink>
      )}
      {e2eRepos.length > 0 && <E2eMenu repos={e2eRepos} />}
      {(repo || extraRepos.length > 0) && tabId && (
        <PrMenu
          tabId={tabId}
          prUrlByRoot={prUrlByRoot}
          current={git?.pr ?? null}
          branchGit={git ?? null}
          ready={!!git && readyToMerge(git, status?.ci ?? null, settings.behindThreshold)}
          e2eFails={!!status?.e2e?.some((r) => r.state === 'failed')}
        />
      )}
      {actions && (
        <ExternalLink url={actions} className="ext-link" title={ciTitle(ci, 'actions', 'run')}>
          <CiDot ci={ci} provider="actions" />
          Actions
          <CiPct ci={ci} provider="actions" />
        </ExternalLink>
      )}
      {extraRepos.map((r) => {
        const link = extraCiLink(r)
        if (!link) return null
        return (
          <span key={r.root} className="repo-ci">
            <span className="repo-ci-name" title={r.root}>
              {nameOf(r.root)}
            </span>
            <ExternalLink
              url={link.url}
              className="ext-link"
              title={ciTitle(r.ci, link.provider, 'build')}
            >
              <CiDot ci={r.ci} provider={link.provider} />
              {link.label}
              <CiPct ci={r.ci} provider={link.provider} />
            </ExternalLink>
          </span>
        )
      })}
      {releases && (
        <ExternalLink url={releases} className="ext-link">
          Releases
        </ExternalLink>
      )}
      {downloads && (
        <ExternalLink
          url={downloads.url}
          className="ext-link"
          title={`${downloads.count} file${downloads.count === 1 ? '' : 's'}${downloads.latest ? ` — newest: ${downloads.latest}` : ''}`}
        >
          Downloads
        </ExternalLink>
      )}
      <ConnectionsChip />
      <VolumeControl />
      <AwakeClock />
      <span className="clock">
        {new Date(now).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' })}
      </span>
    </div>
  )
}
