import { homedir } from 'os'
import type {
  BoardCi,
  BoardWorktree,
  BranchHistoryEntry,
  ReviewItem,
  StartPlan,
  TabStatus,
  WorkBoardState,
  WorkContext
} from '../shared/types'
import { fetchMyIssues, fetchStatusChanges, ticketsNotMine } from './jira-client'
import { branchTicket } from '../shared/jira-labels'
import { commitStatuses, myWorkspacePrs, recentWorkspaceRepos } from './bitbucket-prs'
import { bitbucketViewer, gh } from './pr-list'
import { bitbucketReposOf } from './review-queue'
import { loginShellEnv } from './shell-env'
import { bitbucketStatusesCi } from './ci-data'
import {
  excludedStatus,
  GITHUB_WORK_QUERY,
  joinWork,
  mapBitbucketMyPrs,
  mapGithubWork,
  mapMyJiraIssues,
  mapStatusSince,
  type BoardTicket,
  type SourceIssue,
  type SourcePr
} from './work-board-data'
import { startsFor, type LocalRepo } from './work-start-data'
import { commanderPrs, commanderTickets, type CommanderBoard } from './commander-board-data'
import { lastSessionOn, listWorktrees, localRepos, planStart } from './work-start'
import { diskUse, removedDir, settledWork } from './worktree-work'

const POLL_MS = 5 * 60_000
/** a first baseline soon after launch, so changes notify from the next sweep on */
const FIRST_SWEEP_MS = 30_000
const LOOKUPS_MS = 20_000

interface Sources {
  tickets: BoardTicket[]
  bitbucket: SourcePr[]
  github: { prs: SourcePr[]; issues: SourceIssue[] }
}

/**
 * My open work across Jira, Bitbucket and GitHub for the Work board. Sweeps
 * every 5 minutes while the board is open; a failing source keeps what it
 * last had, and says so in `errors`.
 */
export class WorkBoard {
  private sources: Sources = { tickets: [], bitbucket: [], github: { prs: [], issues: [] } }
  private state: WorkBoardState = {
    items: [],
    worktrees: [],
    errors: [],
    sweptAt: null,
    sweeping: false
  }
  /** finished builds per commit never change; running ones are asked again */
  private builds = new Map<string, BoardCi | null>()
  private repos: LocalRepo[] = []
  /** the sweep under way, for callers that need its result */
  private sweepRun: Promise<void> | null = null
  /** ticket key → who has it, for my PRs whose ticket isn't on my name */
  private handedOff = new Map<string, string>()
  /** when each ticket entered its status, keyed by ticket and status */
  private statusSince = new Map<string, number | null>()
  private plans = new Map<string, StartPlan | null>()
  /** `root\nbranch` → a conversation to resume there; cleared each sweep */
  private resumable = new Map<string, boolean>()
  /** a fresh sweep asked for while another ran */
  private freshAfter: Promise<void> | null = null
  private planning: Promise<void> | null = null
  private planAgain = false

  constructor(
    private readonly deps: {
      contexts: () => WorkContext[]
      reviews: () => ReviewItem[]
      snapshots: () => TabStatus[]
      /** a session writes in the folder */
      heldBy: (dir: string) => boolean
      history: () => BranchHistoryEntry[]
      isOpen: () => boolean
      /** sweep while the board is closed too */
      watching: () => boolean
      onChange: (state: WorkBoardState) => void
      /** fresh results of a sweep */
      onSwept: (items: WorkBoardState['items']) => void
      /** AI Commander's local board; null when it isn't running */
      commander: (fresh: boolean) => Promise<CommanderBoard | null>
    }
  ) {}

  start(): void {
    const tick = (): void => {
      if (this.deps.isOpen() || this.deps.watching()) void this.sweep()
    }
    setTimeout(tick, FIRST_SWEEP_MS)
    setInterval(tick, POLL_MS)
  }

  get(): WorkBoardState {
    return this.state
  }

  /** After a move or a merge too: every source is asked again, past its caches. */
  refresh(): void {
    void this.sweep(true)
  }

  /** The board as of at most `maxAgeMs` ago, sweeping first when it is older. */
  async current(maxAgeMs: number): Promise<WorkBoardState> {
    const at = this.state.sweptAt
    if (!at || Date.now() - at > maxAgeMs) await this.sweep()
    return this.state
  }

  /** The local clones, found now if no sweep has yet: that needs no Jira or PR fetch. */
  async localClones(): Promise<LocalRepo[]> {
    if (!this.repos.length) this.repos = await localRepos(this.seedRoots())
    return this.repos
  }

  /** The worktrees as they are now, for removing some. */
  async worktreesNow(): Promise<BoardWorktree[]> {
    this.repos = await localRepos(this.seedRoots())
    const worktrees = await listWorktrees(
      this.repos,
      this.deps.snapshots(),
      this.deps.heldBy,
      settledWork
    )
    this.publish({ worktrees })
    return worktrees
  }

  /** One of them, looked at again. */
  async worktreeNow(root: string): Promise<BoardWorktree | null> {
    const repo = this.repos.filter((r) => r.root === root)
    const [wt] = await listWorktrees(repo, this.deps.snapshots(), this.deps.heldBy, settledWork)
    return wt ?? null
  }

  /** Reviews or settings changed: rebuild the cards without fetching. */
  rejoin(): void {
    this.publish({ items: this.join() })
  }

  /** Tabs changed: work out again what ▶ session would do, and which worktrees are in use. */
  replan(): void {
    if (this.planning) {
      this.planAgain = true
      return
    }
    this.planning = this.plan()
      .catch(() => {})
      .finally(() => {
        this.planning = null
        if (this.planAgain) {
          this.planAgain = false
          this.replan()
        }
      })
  }

  private async plan(): Promise<void> {
    const snaps = this.deps.snapshots()
    const open = new Set(snaps.map((s) => s.sessionId).filter((id): id is string => !!id))
    const resumable = async (root: string, branch: string): Promise<boolean> => {
      const key = `${root}\n${branch}`
      if (!this.resumable.has(key)) {
        this.resumable.set(key, !!(await lastSessionOn(root, branch, open)))
      }
      return this.resumable.get(key)!
    }
    const items = this.join()
    const plans = await Promise.all(
      items.map((i) => planStart(i, snaps, resumable).catch(() => null))
    )
    this.plans = new Map(items.map((item, n) => [item.id, plans[n]]))
    const worktrees = await listWorktrees(this.repos, snaps, this.deps.heldBy)
    this.publish({ items: this.join(), worktrees })
    // measured by the time someone opens the list
    if (this.deps.isOpen())
      void diskUse(
        worktrees.map((w) => removedDir(w.root)),
        0
      )
  }

  /** One sweep at a time; a caller during one waits for it, a fresh one for the next. */
  private sweep(fresh = false): Promise<void> {
    if (!this.sweepRun) {
      this.sweepRun = this.sweepOnce(fresh).finally(() => {
        this.sweepRun = null
        // by then the worktrees' first PR lookups are back
        if (this.deps.isOpen()) setTimeout(() => this.replan(), LOOKUPS_MS)
      })
      return this.sweepRun
    }
    if (!fresh) return this.sweepRun
    this.freshAfter ??= this.sweepRun.then(() => {
      this.freshAfter = null
      return this.sweep(true)
    })
    return this.freshAfter
  }

  private async sweepOnce(fresh: boolean): Promise<void> {
    this.publish({ sweeping: true })
    const contexts = this.deps.contexts()
    const errors: string[] = []
    const settle = async <T>(
      run: () => Promise<T>
    ): Promise<{ value: T | null; error: string | null }> => {
      try {
        return { value: await run(), error: null }
      } catch (e) {
        return { value: null, error: e instanceof Error ? e.message : String(e) }
      }
    }
    const attempt = async <T>(label: string, run: () => Promise<T>): Promise<T | null> => {
      const { value, error } = await settle(run)
      if (error) errors.push(`${label}: ${error}`)
      return value
    }
    const workspaces = [...new Set(contexts.flatMap((c) => c.bitbucketWorkspaces))]
    const jiraOn = contexts.some((c) => c.jira)
    const [commander, jira, bitbucket, github, repos] = await Promise.all([
      jiraOn || workspaces.length ? this.deps.commander(fresh) : null,
      jiraOn
        ? settle(async () => mapMyJiraIssues(await fetchMyIssues('Work board')))
        : { value: [], error: null },
      workspaces.length ? settle(() => this.bitbucketPrs(workspaces)) : { value: [], error: null },
      contexts.some((c) => c.github)
        ? attempt('GitHub', async () => {
            const out = await gh(
              ['api', 'graphql', '-f', `query=${GITHUB_WORK_QUERY}`],
              homedir(),
              await loginShellEnv()
            )
            return mapGithubWork(JSON.parse(out))
          })
        : { prs: [], issues: [] },
      localRepos(this.seedRoots())
    ])
    this.repos = repos
    // AI Commander's board decides which tickets and their status; Jira only adds type and labels
    let tickets = jira.value
    let ticketsFrom: WorkBoardState['ticketsFrom'] = jiraOn ? 'jira' : null
    if (jiraOn && commander) {
      tickets = commanderTickets(commander, jira.value)
      ticketsFrom = 'ai-commander'
    } else if (jira.error) errors.push(`Jira: ${jira.error}`)
    let prs = bitbucket.value
    if (bitbucket.error) {
      if (commander) {
        prs = commanderPrs(commander).filter((p) => workspaces.includes(p.owner))
      } else errors.push(`Bitbucket: ${bitbucket.error}`)
    }
    this.sources = {
      tickets: tickets ?? this.sources.tickets,
      bitbucket: prs ?? this.sources.bitbucket,
      github: github ?? this.sources.github
    }
    const mine = new Set(this.sources.tickets.map((t) => t.key))
    const orphans = [...this.sources.bitbucket, ...this.sources.github.prs]
      .map((p) => branchTicket(p.pr.branch))
      .filter((k): k is string => !!k && !mine.has(k))
    if (orphans.length && jira.value) {
      const others = await attempt('Jira assignees', () => ticketsNotMine([...new Set(orphans)]))
      if (others) this.handedOff = others
    }
    await this.learnStatusSince(this.sources.tickets)
    this.resumable.clear()
    this.publish({
      items: this.join(),
      errors,
      ticketsFrom,
      sweptAt: Date.now(),
      sweeping: false
    })
    this.deps.onSwept(this.state.items)
    this.replan()
  }

  private join(): WorkBoardState['items'] {
    const contexts = this.deps.contexts()
    const history = this.deps.history()
    return joinWork({
      contexts,
      tickets: this.sources.tickets.map((t) => ({
        ...t,
        statusSince: this.statusSince.get(`${t.key}:${t.status}`) ?? null
      })),
      prs: [...this.sources.bitbucket, ...this.sources.github.prs],
      issues: this.sources.github.issues,
      reviews: this.deps.reviews()
    }).map((item) => ({
      ...item,
      starts: startsFor(item, this.repos, history, contexts),
      handedOff:
        item.kind === 'pr'
          ? (this.handedOff.get(branchTicket(item.prs[0]?.branch ?? '') ?? '') ?? null)
          : null,
      plan: this.plans.get(item.id) ?? null
    }))
  }

  /** Asks Jira only for tickets whose status is new to us; a failed ask is tried next sweep. */
  private async learnStatusSince(tickets: readonly BoardTicket[]): Promise<void> {
    const exclude = this.deps.contexts().find((c) => c.jira)?.jira?.excludeStatuses ?? []
    const shown = tickets.filter((t) => !excludedStatus(t.status, exclude))
    const id = (t: BoardTicket): string => `${t.key}:${t.status}`
    const keep = new Set(shown.map(id))
    for (const known of this.statusSince.keys())
      if (!keep.has(known)) this.statusSince.delete(known)
    const asked = shown.filter((t) => !this.statusSince.has(id(t)))
    // a few at a time: the first sweep asks for every ticket
    for (let i = 0; i < asked.length; i += 4) {
      await Promise.all(
        asked.slice(i, i + 4).map((t) =>
          fetchStatusChanges(t.key).then(
            (body) => void this.statusSince.set(id(t), mapStatusSince(body)),
            () => {}
          )
        )
      )
    }
  }

  /** Repos a card could start in: every folder a branch was used in, and open tabs'. */
  private seedRoots(): string[] {
    const roots = this.deps.history().map((e) => e.root)
    for (const s of this.deps.snapshots()) roots.push(s.cwd, ...s.extraRepos.map((r) => r.root))
    return [...new Set(roots)]
  }

  private async bitbucketPrs(workspaces: string[]): Promise<SourcePr[]> {
    const me = await this.bitbucketAccount(workspaces)
    if (!me) throw new Error('could not find your account id')
    const lists = await Promise.all(
      workspaces.map(async (ws) => mapBitbucketMyPrs(await myWorkspacePrs(ws, me), ws))
    )
    const prs = lists.flat()
    await Promise.all(
      prs.map(async (src) => {
        if (src.hash) src.pr.ci = await this.build(src.pr.repo, src.hash)
      })
    )
    return prs
  }

  private async build(repo: string, hash: string): Promise<BoardCi | null> {
    const key = `${repo}@${hash}`
    const known = this.builds.get(key)
    if (known !== undefined && known?.state !== 'running') return known
    try {
      const ci = bitbucketStatusesCi(await commitStatuses(repo, hash))
      this.builds.set(key, ci)
      return ci
    } catch {
      return known ?? null
    }
  }

  /** My account id, found through a repo a tab has open or a recently active one. */
  private async bitbucketAccount(workspaces: string[]): Promise<string | null> {
    for (const repo of bitbucketReposOf(this.deps.snapshots()).values()) {
      const id = await bitbucketViewer(repo)
      if (id) return id
    }
    for (const ws of workspaces) {
      for (const repo of await recentWorkspaceRepos(ws)) {
        const id = await bitbucketViewer(repo)
        if (id) return id
      }
    }
    return null
  }

  private publish(patch: Partial<WorkBoardState>): void {
    this.state = { ...this.state, ...patch }
    this.deps.onChange(this.state)
  }
}
