import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { afterEach, describe, expect, it } from 'vitest'
import {
  commanderCi,
  commanderPrs,
  commanderTickets,
  commanderTicketStatus,
  usableBoard,
  type CommanderBoard
} from './commander-board-data'
import { CommanderBoardClient } from './commander-board'
import type { BoardTicket } from './work-board-data'

const pr = (id: number, over: object = {}): object => ({
  repo: 'acme/app',
  id,
  url: `https://bitbucket.org/acme/app/pull-requests/${id}`,
  title: `[ABC-${id}] change`,
  state: 'OPEN',
  draft: false,
  sourceBranch: `feature/ABC-${id}-change`,
  updatedOn: '2026-11-10T10:00:00Z',
  approvals: 0,
  commentCount: 3,
  openComments: 1,
  headCommit: 'abc123',
  ci: [],
  ...over
})

const raw = {
  fetchedAt: '2026-11-10T12:00:00Z',
  cards: [
    {
      key: 'ABC-1',
      title: 'Active work',
      url: 'https://example.atlassian.net/browse/ABC-1',
      status: 'Active',
      group: 'in_progress',
      prs: [pr(1)],
      lastActivity: '2026-11-10T11:00:00Z',
      nextStep: 'merge it'
    },
    {
      key: 'ABC-2',
      title: 'Not started',
      url: 'https://example.atlassian.net/browse/ABC-2',
      status: 'To Do',
      group: 'todo',
      prs: [],
      lastActivity: null
    },
    {
      key: 'ABC-3',
      title: '',
      url: 'https://example.atlassian.net/browse/ABC-3',
      status: null,
      group: 'off_board',
      prs: [pr(3, { approvals: 2 }), pr(1)],
      lastActivity: null
    }
  ],
  errors: []
}

const board = (): CommanderBoard => usableBoard(raw)!

describe('usableBoard', () => {
  it('keeps the cards of a board that has my work', () => {
    expect(board().cards.map((c) => c.key)).toEqual(['ABC-1', 'ABC-2', 'ABC-3'])
  })

  it('is null without My work (not signed in) or without cards', () => {
    expect(usableBoard({ ...raw, errors: ['My work: not signed in — run `mxam login`'] })).toBe(
      null
    )
    expect(usableBoard({ error: 'not_found' })).toBe(null)
    expect(usableBoard(null)).toBe(null)
  })

  it('still counts a board with only a PR source failing', () => {
    expect(usableBoard({ ...raw, errors: ['Pull requests: timeout'] })).not.toBe(null)
  })
})

describe('commanderTickets', () => {
  it('maps the cards on my board, not the off-board ones', () => {
    expect(commanderTickets(board(), null)).toEqual([
      {
        key: 'ABC-1',
        status: 'Active',
        category: 'progress',
        summary: 'Active work',
        assignee: null,
        type: '',
        labels: [],
        updated: Date.parse('2026-11-10T11:00:00Z')
      },
      {
        key: 'ABC-2',
        status: 'To Do',
        category: 'todo',
        summary: 'Not started',
        assignee: null,
        type: '',
        labels: [],
        updated: 0
      }
    ])
  })

  it('takes type, labels and assignee from Jira, the status from AI Commander', () => {
    const jira: BoardTicket[] = [
      {
        key: 'ABC-1',
        status: 'Peer review',
        category: 'progress',
        summary: 'x',
        assignee: 'Me',
        type: 'Bug',
        labels: ['Mobile'],
        updated: Date.parse('2026-11-10T11:30:00Z')
      }
    ]
    const [t] = commanderTickets(board(), jira)
    expect(t).toMatchObject({
      status: 'Active',
      assignee: 'Me',
      type: 'Bug',
      labels: ['Mobile'],
      updated: Date.parse('2026-11-10T11:30:00Z')
    })
  })
})

describe('commanderTicketStatus', () => {
  it('finds a ticket on the board, not an off-board or unknown one', () => {
    expect(commanderTicketStatus(board(), 'ABC-2')).toEqual({
      key: 'ABC-2',
      status: 'To Do',
      category: 'todo',
      summary: 'Not started',
      assignee: null
    })
    expect(commanderTicketStatus(board(), 'ABC-3')).toBe(null)
    expect(commanderTicketStatus(board(), 'ABC-9')).toBe(null)
  })
})

describe('commanderPrs', () => {
  it('lists each open PR once', () => {
    const prs = commanderPrs(board())
    expect(prs.map((p) => p.pr.number)).toEqual([1, 3])
    expect(prs[0]).toMatchObject({
      host: 'bitbucket',
      owner: 'acme',
      pr: { review: 'pending', comments: 1, branch: 'feature/ABC-1-change', repo: 'acme/app' }
    })
    expect(prs[1].pr.review).toBe('approved')
  })

  it('skips a PR that is no longer open', () => {
    const b = usableBoard({
      ...raw,
      cards: [{ ...raw.cards[0], prs: [pr(1, { state: 'MERGED' })] }]
    })!
    expect(commanderPrs(b)).toEqual([])
  })
})

describe('commanderCi', () => {
  it('reports the failed build first, then one still running', () => {
    expect(commanderCi([])).toBe(null)
    expect(
      commanderCi([
        { label: 'Jenkins', state: 'success', url: 'j' },
        { label: 'Pipelines', state: 'failed', url: 'p' }
      ])
    ).toEqual({ state: 'failed', url: 'p', name: 'Pipelines' })
    expect(commanderCi([{ label: 'Pipelines', state: 'running', url: null }])).toEqual({
      state: 'running',
      url: '',
      name: 'Pipelines'
    })
    expect(commanderCi([{ label: 'X', state: 'weird' }])?.state).toBe('unknown')
  })
})

describe('CommanderBoardClient', () => {
  let server: Server | null = null
  afterEach(() => {
    server?.close()
    server = null
  })

  const serve = async (handler: (url: string) => [number, unknown]): Promise<string> => {
    server = createServer((req, res) => {
      const [status, body] = handler(req.url ?? '')
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(server!.address() as AddressInfo).port}/board.json`
  }

  // the plain read answers late, with one card; the fresh one at once, with all three
  const serveSlow = async (): Promise<string> => {
    server = createServer((req, res) => {
      const fresh = (req.url ?? '').includes('refresh=1')
      setTimeout(
        () => {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(fresh ? raw : { ...raw, cards: raw.cards.slice(0, 1) }))
        },
        fresh ? 0 : 150
      )
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(server!.address() as AddressInfo).port}/board.json`
  }

  it('reads the board, from its cache within maxAge, and asks fresh on request', async () => {
    const urls: string[] = []
    const url = await serve((u) => {
      urls.push(u)
      return [200, raw]
    })
    const client = new CommanderBoardClient(() => url)
    expect((await client.get({ maxAgeMs: 60_000 }))?.cards).toHaveLength(3)
    await client.get({ maxAgeMs: 60_000 })
    await client.get({ maxAgeMs: 60_000, fresh: true })
    expect(urls).toEqual(['/board.json', '/board.json?refresh=1'])
  })

  it('keeps a fresh board when an older read answers after it', async () => {
    const url = await serveSlow()
    const client = new CommanderBoardClient(() => url)
    const older = client.get({ maxAgeMs: 0 })
    const fresh = await client.get({ maxAgeMs: 0, fresh: true })
    await older
    expect(fresh?.cards).toHaveLength(3)
    expect((await client.get({ maxAgeMs: 60_000 }))?.cards).toHaveLength(3)
  })

  it('is null when the server runs without --board', async () => {
    const url = await serve(() => [404, { error: 'not_found' }])
    expect(await new CommanderBoardClient(() => url).get({ maxAgeMs: 0 })).toBe(null)
  })

  it('is null when nothing listens', async () => {
    const url = await serve(() => [200, raw])
    await new Promise<void>((resolve) => server!.close(() => resolve()))
    server = null
    expect(await new CommanderBoardClient(() => url).get({ maxAgeMs: 0 })).toBe(null)
  })
})
