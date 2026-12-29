import type { TabId } from '../shared/types'
import { flatText } from './tty-text'

/** What a tab's session is doing, as far as moving it matters. */
export interface MoveState {
  /** why nothing may be typed into it now; null when it is free */
  blocker: string | null
  /** a permission prompt is open: it moves along and is asked again */
  permission: boolean
  /** its own tool calls in flight */
  tools: string[]
  /** its subagents' */
  agentTools: string[]
}

export interface MoveDeps {
  state: (tabId: TabId) => MoveState
  write: (tabId: TabId, data: string) => void
  /** the tab's terminal output from now on; returns the stop */
  watch: (tabId: TabId, onData: (data: string) => void) => () => void
  /** the session behind a background job started after `since`; null when there is none */
  jobSession: (tabId: TabId, jobId: string, since: number) => Promise<string | null>
  now: () => number
  sleep: (ms: number) => Promise<void>
}

export type MoveResult =
  { ok: true; jobId: string; sessionId: string } | { ok: false; reason: string }

/** Ctrl+B turns these into background tasks, which move along. */
const BACKGROUNDABLE = new Set(['Bash', 'Agent', 'Task'])
const CTRL_B = '\x02'
const ESC = '\x1b'
const CTRL_B_AGAIN_MS = 2_000
/** a dialog reported open this long is no leftover of one just closed */
const BLOCKER_SETTLE_MS = 1_000
const GAP_WAIT_MS = 60_000
/** with several subagents there may never be a moment without any call */
const AGENT_GAP_WAIT_MS = 20_000
const MOVE_WAIT_MS = 20_000
const POLL_MS = 50
/** lets the TUI take the paste in before Enter */
const ENTER_DELAY_MS = 100
const MAX_ATTEMPTS = 4

const CONFIRM = 'Backgroundthissession?'
const DONE = /backgrounded·([0-9a-f]{8})/g

/**
 * Wait until no tool call is in flight: a call cut off by the move is lost, and
 * Claude then runs a command again. Returns why it can't be, or null.
 */
async function untilBetweenCalls(tabId: TabId, d: MoveDeps, start: number): Promise<string | null> {
  let ctrlB = -Infinity
  let blockedSince: number | null = null
  for (;;) {
    const s = d.state(tabId)
    if (s.permission) return null
    if (s.blocker) {
      blockedSince ??= d.now()
      if (d.now() - blockedSince >= BLOCKER_SETTLE_MS) return s.blocker
    } else {
      blockedSince = null
      const waited = d.now() - start
      if (s.tools.length === 0 && (s.agentTools.length === 0 || waited > AGENT_GAP_WAIT_MS)) {
        return null
      }
      if (waited > GAP_WAIT_MS) return `it is in the middle of a ${s.tools[0]} call`
      if (
        s.tools.length > 0 &&
        s.tools.every((t) => BACKGROUNDABLE.has(t)) &&
        d.now() - ctrlB > CTRL_B_AGAIN_MS
      ) {
        d.write(tabId, CTRL_B)
        ctrlB = d.now()
      }
    }
    await d.sleep(POLL_MS)
  }
}

/** Move a tab's session to the background with Claude Code's own `/bg`. */
export async function moveToBackground(tabId: TabId, d: MoveDeps): Promise<MoveResult> {
  const start = d.now()
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const why = await untilBetweenCalls(tabId, d, start)
    if (why) return { ok: false, reason: why }
    const res = await tryMove(tabId, d)
    if (res !== 'again') return res
  }
  return { ok: false, reason: 'it kept starting tool calls' }
}

async function tryMove(tabId: TabId, d: MoveDeps): Promise<MoveResult | 'again'> {
  const since = d.now()
  let out = ''
  const stop = d.watch(tabId, (data) => (out = (out + data).slice(-65_536)))
  try {
    d.write(tabId, `${ESC}[200~/bg${ESC}[201~`)
    await d.sleep(ENTER_DELAY_MS)
    d.write(tabId, '\r')
    const refused = new Set<string>()
    while (d.now() - since < MOVE_WAIT_MS) {
      await d.sleep(POLL_MS)
      const text = flatText(out)
      // the text alone proves nothing: a conversation can hold the same words
      for (const [, jobId] of text.matchAll(DONE)) {
        if (refused.has(jobId)) continue
        const sessionId = await d.jobSession(tabId, jobId, since)
        if (sessionId) return { ok: true, jobId, sessionId }
        refused.add(jobId)
      }
      if (text.includes(CONFIRM)) {
        out = ''
        const s = d.state(tabId)
        // the turn went on behind the dialog: stay, and take the next gap
        if (!s.permission && s.tools.length > 0) {
          d.write(tabId, ESC)
          return 'again'
        }
        d.write(tabId, '\r')
      }
    }
    return { ok: false, reason: 'Claude Code did not move it' }
  } finally {
    stop()
  }
}
