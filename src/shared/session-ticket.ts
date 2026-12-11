import type { GitInfo } from './types'

export interface SessionTicket {
  key: string
  /** the tracker's title; null when it isn't known (no Jira, a GitHub branch) */
  title: string | null
}

const TICKET_KEY = /[A-Z][A-Z0-9]+-\d+/

/** The ticket a checkout works on: Jira's when connected, else the key in the branch. */
export function ticketOf(git: GitInfo | null | undefined): SessionTicket | null {
  if (git?.ticket) return { key: git.ticket.key, title: git.ticket.summary || null }
  const key = git?.branch?.match(TICKET_KEY)?.[0]
  return key ? { key, title: null } : null
}

const TRUNKS = new Set(['main', 'master', 'develop', 'HEAD'])

/** A branch worth naming work after; null for a trunk or none. */
export function workBranch(git: GitInfo | null | undefined): string | null {
  const branch = git?.branch?.trim()
  return branch && !TRUNKS.has(branch) ? branch : null
}

/** "bugfix/x" → "bug/x", as the tab subtitle shows a branch. */
export function shortBranch(branch: string): string {
  return branch.replace(/^bugfix\//, 'bug/').replace(/^feature\//, 'feat/')
}

/** The line under a session's name: its ticket, else its branch. */
export function sessionSubtitle(git: GitInfo | null | undefined): string {
  const ticket = ticketOf(git)
  if (ticket) return ticket.title ? `${ticket.key} ${ticket.title}` : ticket.key
  const branch = workBranch(git)
  return branch ? shortBranch(branch) : ''
}
