import { describe, expect, it } from 'vitest'
import type { GitInfo } from './types'
import { sessionSubtitle, ticketOf } from './session-ticket'

const git = (branch: string, summary?: string): GitInfo =>
  ({
    branch,
    ticket: summary
      ? { key: 'MTX-11635', summary, status: 'Active', category: 'progress', assignee: null }
      : null
  }) as GitInfo

describe('ticketOf', () => {
  it("takes Jira's ticket, else the key in the branch", () => {
    expect(ticketOf(git('bugfix/MTX-11635-race', 'Planning race'))).toEqual({
      key: 'MTX-11635',
      title: 'Planning race'
    })
    expect(ticketOf(git('feature/MTX-2-outbox'))).toEqual({ key: 'MTX-2', title: null })
    expect(ticketOf(git('feat/board-times'))).toBeNull()
    expect(ticketOf(null)).toBeNull()
  })
})

describe('sessionSubtitle', () => {
  it('shows the ticket, else the short branch, and nothing on a trunk', () => {
    expect(sessionSubtitle(git('bugfix/MTX-11635-race', 'Planning race'))).toBe(
      'MTX-11635 Planning race'
    )
    expect(sessionSubtitle(git('feature/MTX-2-outbox'))).toBe('MTX-2')
    expect(sessionSubtitle(git('feature/board-times'))).toBe('feat/board-times')
    expect(sessionSubtitle(git('main'))).toBe('')
  })
})
