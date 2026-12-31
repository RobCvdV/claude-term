import { tmpdir } from 'os'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => `${tmpdir()}/no-such-profile` },
  safeStorage: {}
}))

import { fetchTicket, fetchTicketStatus, fetchTodos, ticketsNotMine } from './jira-client'
import { issuesOf, setJiraRelay } from './jira-relay'
import type { McpRelay, RelayRequest } from './mcp-relay'

/** A relay answering each search with `issues`; what it was asked is kept. */
function fake(issues: object[] | Error): RelayRequest[] {
  const asked: RelayRequest[] = []
  setJiraRelay({
    call: async (req: RelayRequest) => {
      asked.push(req)
      if (issues instanceof Error) throw issues
      return req.tool === 'atlassianUserInfo'
        ? { data: { accountId: 'me' } }
        : { issues: { nodes: issues } }
    }
  } as unknown as McpRelay)
  return asked
}

afterEach(() => setJiraRelay(null))

describe('Jira reads through the Claude connection', () => {
  it('maps a ticket, with its markdown description', async () => {
    const asked = fake([
      {
        key: 'MTX-1',
        fields: {
          summary: 'Login',
          description: '## Problem\n\nIt breaks.',
          issuetype: { name: 'Bug' },
          status: { name: 'Active', statusCategory: { key: 'indeterminate' } },
          assignee: { accountId: 'me', displayName: 'Me' }
        }
      }
    ])
    expect(await fetchTicket('MTX-1')).toEqual({
      key: 'MTX-1',
      summary: 'Login',
      type: 'Bug',
      description: '## Problem\n\nIt breaks.',
      assigneeId: 'me',
      status: 'Active'
    })
    expect(asked[0].args).toMatchObject({ jql: 'key = "MTX-1"', maxResults: 1 })
    expect(await fetchTicketStatus('MTX-1')).toMatchObject({ status: 'Active', assignee: 'Me' })
  })

  it('knows no status for a ticket Jira does not have', async () => {
    fake([])
    expect(await fetchTicketStatus('MTX-9')).toBeNull()
    await expect(fetchTicket('MTX-9')).rejects.toThrow('no ticket MTX-9')
  })

  it('marks my to-dos', async () => {
    fake([
      { key: 'MTX-1', fields: { summary: 'a', assignee: { accountId: 'me' } } },
      { key: 'MTX-2', fields: { summary: 'b', assignee: null } }
    ])
    const { todos } = await fetchTodos(['One'])
    expect(todos.map((t) => [t.key, t.mine])).toEqual([
      ['MTX-1', true],
      ['MTX-2', false]
    ])
  })

  it('asks for many assignees at once', async () => {
    const asked = fake([
      { key: 'MTX-1', fields: { assignee: { accountId: 'me' } } },
      { key: 'MTX-2', fields: { assignee: { accountId: 'x', displayName: 'Ann' } } },
      { key: 'MTX-3', fields: {} }
    ])
    const others = await ticketsNotMine(['MTX-1', 'MTX-2', 'MTX-3', 'MTX-4'])
    expect([...others]).toEqual([
      ['MTX-2', 'Ann'],
      ['MTX-3', 'unassigned']
    ])
    expect(asked.filter((r) => r.tool !== 'atlassianUserInfo')).toHaveLength(1)
  })

  it('says why when there is no token to fall back to', async () => {
    fake(new Error('needs a sign-in'))
    await expect(fetchTicketStatus('MTX-1')).rejects.toThrow(/needs a sign-in.*no API token/)
  })

  it('reads both shapes of a search answer', () => {
    expect(issuesOf({ issues: [{ key: 'A' }] })).toEqual([{ key: 'A' }])
    expect(issuesOf({ issues: { nodes: [{ key: 'A' }] } })).toEqual([{ key: 'A' }])
    expect(() => issuesOf('sorry')).toThrow(/unexpected answer/)
  })
})
