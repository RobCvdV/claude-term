/** The hidden Claude session that carries Jira calls, and the calls it (or our own token) made. */

export type RelayState =
  /** paused in the Connections window */
  | 'off'
  /** starts with the first call */
  | 'idle'
  | 'starting'
  | 'ready'
  /** Claude Code needs a sign-in for the service */
  | 'signin'
  | 'error'

export interface RelayCall {
  id: number
  at: number
  /** what in claude-term asked */
  who: string
  service: string
  /** the operation, or the REST path for a call with our own token */
  what: string
  /** what was asked for: the JQL, or the call's arguments */
  detail: string
  /** it changes something, rather than reads */
  change: boolean
  via: 'claude' | 'token'
  state: 'running' | 'ok' | 'failed' | 'refused'
  ms: number | null
  /** "12 tickets", or why it failed */
  result: string | null
}

export interface RelayStatus {
  state: RelayState
  /** the connected server when ready, else what is wrong */
  message: string | null
}

export interface RelayView extends RelayStatus {
  /** newest first */
  calls: RelayCall[]
}
