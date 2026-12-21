import type { BoardCi, CiState, TicketStatus } from '../shared/types'
import type { BoardTicket, SourcePr } from './work-board-data'

// Pure mapping of AI Commander's local board (`mxam serve --board`, GET /board.json).

interface CommanderCi {
  label?: string
  state?: string
  url?: string | null
}

interface CommanderPr {
  repo?: string
  id?: number
  url?: string
  title?: string
  state?: string
  draft?: boolean
  sourceBranch?: string
  updatedOn?: string
  approvals?: number
  openComments?: number | null
  commentCount?: number
  headCommit?: string
  ci?: CommanderCi[]
}

export interface CommanderCard {
  key: string
  title: string
  url: string
  status: string | null
  /** todo | in_progress | review | deploy, or off_board: work on a ticket not on my board */
  group: string
  prs: CommanderPr[]
  lastActivity: string | null
}

export interface CommanderBoard {
  cards: CommanderCard[]
  errors: string[]
}

const time = (iso: string | null | undefined): number => (iso ? Date.parse(iso) || 0 : 0)

/** The board, or null when it holds no tickets of its own (not signed in to the portal, no Atlassian token). */
export function usableBoard(body: unknown): CommanderBoard | null {
  const b = body as { cards?: unknown; errors?: unknown } | null
  if (!b || !Array.isArray(b.cards)) return null
  const errors = Array.isArray(b.errors) ? b.errors.filter((e) => typeof e === 'string') : []
  if (errors.some((e) => e.startsWith('My work'))) return null
  const cards = (b.cards as Partial<CommanderCard>[]).filter(
    (c): c is CommanderCard => typeof c?.key === 'string' && typeof c.group === 'string'
  )
  return { cards: cards.map((c) => ({ ...c, prs: Array.isArray(c.prs) ? c.prs : [] })), errors }
}

const onBoard = (c: CommanderCard): boolean => c.group !== 'off_board' && !!c.status

function ticketOf(c: CommanderCard): TicketStatus {
  return {
    key: c.key,
    status: c.status ?? '',
    category: c.group === 'todo' ? 'todo' : 'progress',
    summary: c.title ?? '',
    assignee: null
  }
}

/** The tickets on my board; Jira adds type and labels when it answered too. */
export function commanderTickets(
  board: CommanderBoard,
  jira: readonly BoardTicket[] | null
): BoardTicket[] {
  const known = new Map((jira ?? []).map((t) => [t.key, t]))
  return board.cards.filter(onBoard).map((c) => {
    const own = { ...ticketOf(c), type: '', labels: [], updated: time(c.lastActivity) }
    const j = known.get(c.key)
    if (!j) return own
    return {
      ...own,
      category: j.status === own.status ? j.category : own.category,
      assignee: j.assignee,
      type: j.type,
      labels: j.labels,
      updated: Math.max(own.updated, j.updated)
    }
  })
}

/** One ticket's status, for a tab's branch; null when it is not on my board. */
export function commanderTicketStatus(board: CommanderBoard, key: string): TicketStatus | null {
  const c = board.cards.find((x) => x.key === key)
  return c && onBoard(c) ? ticketOf(c) : null
}

const CI_STATES: readonly string[] = ['success', 'failed', 'running']

/** The PR's builds as one: any failed one, else any still running, else green. */
export function commanderCi(groups: readonly CommanderCi[] | undefined): BoardCi | null {
  if (!groups?.length) return null
  const pick =
    groups.find((g) => g.state === 'failed') ??
    groups.find((g) => g.state !== 'success') ??
    groups[0]
  const state = (CI_STATES.includes(pick.state ?? '') ? pick.state : 'unknown') as CiState
  return { state, url: pick.url ?? '', name: pick.label ?? '' }
}

/** Every open PR on the board's cards, for when Bitbucket can't be asked directly. */
export function commanderPrs(board: CommanderBoard): SourcePr[] {
  const seen = new Set<string>()
  const out: SourcePr[] = []
  for (const pr of board.cards.flatMap((c) => c.prs)) {
    if (!pr.url || pr.id == null || !pr.repo || seen.has(pr.url)) continue
    if (pr.state && pr.state !== 'OPEN') continue
    seen.add(pr.url)
    const approvals = pr.approvals ?? 0
    const updated = time(pr.updatedOn)
    out.push({
      pr: {
        url: pr.url,
        number: pr.id,
        title: pr.title ?? '',
        // the board does not say whether changes were requested
        review: approvals > 0 ? 'approved' : 'pending',
        approvals,
        draft: !!pr.draft,
        comments: pr.openComments ?? pr.commentCount ?? null,
        repo: pr.repo,
        branch: pr.sourceBranch ?? '',
        ci: commanderCi(pr.ci),
        updated
      },
      host: 'bitbucket',
      owner: pr.repo.split('/')[0],
      updated,
      hash: pr.headCommit
    })
  }
  return out
}
