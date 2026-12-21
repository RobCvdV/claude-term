import { usableBoard, type CommanderBoard } from './commander-board-data'

/** `mxam serve` reads its port from the same variable. */
export function commanderBoardUrl(env: NodeJS.ProcessEnv = process.env): string {
  return `http://127.0.0.1:${env['MX_LOCAL_HELPER_PORT'] || '5386'}/board.json`
}

/** a fresh board makes the server ask the portal, Jira and Bitbucket first */
const TIMEOUT_MS = 30_000

/**
 * AI Commander's local board, when `mxam serve --board` runs on this Mac.
 * null when it doesn't (or holds no tickets); a miss is remembered like a hit,
 * so a stopped server costs one refused connection per `maxAgeMs`.
 */
export class CommanderBoardClient {
  /** `asked`: which request it answers, in the order they went out */
  private last: { at: number; asked: number; board: CommanderBoard | null } | null = null
  private asked = 0
  private inflight: Promise<CommanderBoard | null> | null = null

  constructor(private readonly url: () => string = () => commanderBoardUrl()) {}

  /** `fresh` makes the server skip its own minute-long cache too. */
  async get(opts: { maxAgeMs: number; fresh?: boolean }): Promise<CommanderBoard | null> {
    if (!opts.fresh && this.last && Date.now() - this.last.at < opts.maxAgeMs) {
      return this.last.board
    }
    if (this.inflight && !opts.fresh) return this.inflight
    const asked = ++this.asked
    const run: Promise<CommanderBoard | null> = this.fetchBoard(!!opts.fresh).then((board) => {
      // an older read that answers late doesn't replace a newer one
      if (!this.last || asked > this.last.asked) this.last = { at: Date.now(), asked, board }
      if (this.inflight === run) this.inflight = null
      return board
    })
    this.inflight = run
    return run
  }

  private async fetchBoard(fresh: boolean): Promise<CommanderBoard | null> {
    try {
      const res = await fetch(`${this.url()}${fresh ? '?refresh=1' : ''}`, {
        signal: AbortSignal.timeout(TIMEOUT_MS)
      })
      return res.ok ? usableBoard(await res.json()) : null
    } catch {
      return null
    }
  }
}
