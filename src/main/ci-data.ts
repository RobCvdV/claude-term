import type { BoardCi, CiState } from '../shared/types'

/** Map raw CI provider responses to a CiState. Pure, no I/O. */

/**
 * The Jenkins login for `url` from the shell's variables, as a header value:
 * our own, else the dev-build plugin's when it is for the same server.
 */
export function jenkinsAuth(env: NodeJS.ProcessEnv, url: string): string | null {
  const basic = (user?: string, token?: string): string | null =>
    user && token ? 'Basic ' + Buffer.from(`${user}:${token}`).toString('base64') : null
  const own = basic(env['JENKINS_USER'], env['JENKINS_API_TOKEN'] ?? env['JENKINS_TOKEN'])
  if (own) return own
  const server = env['DEV_BUILD_JENKINS_URL']
  if (!server || !URL.canParse(server) || new URL(server).origin !== new URL(url).origin)
    return null
  return basic(env['DEV_BUILD_JENKINS_USER'], env['DEV_BUILD_JENKINS_TOKEN'])
}

/** Jenkins `lastBuild/api/json`. */
export function jenkinsCiState(body: { building?: boolean; result?: string | null }): CiState {
  if (body.building) return 'running'
  switch (body.result) {
    case 'SUCCESS':
      return 'success'
    case 'FAILURE':
    case 'UNSTABLE':
      return 'failed'
    case 'ABORTED':
      return 'stopped'
    default:
      return 'unknown'
  }
}

/** `gh run list --json status,conclusion` (newest run first). */
export function actionsCiState(runs: { status?: string; conclusion?: string | null }[]): CiState {
  const run = runs[0]
  if (!run) return 'unknown'
  if (run.status === 'in_progress' || run.status === 'queued' || run.status === 'waiting') {
    return 'running'
  }
  switch (run.conclusion) {
    case 'success':
      return 'success'
    case 'failure':
    case 'timed_out':
    case 'startup_failure':
      return 'failed'
    case 'cancelled':
      return 'stopped'
    default:
      return 'unknown'
  }
}

/** CircleCI v2 workflows of the branch's newest pipeline. */
export function circleCiCiState(workflows: { status?: string }[]): CiState {
  if (workflows.length === 0) return 'unknown'
  const statuses = workflows.map((w) => w.status)
  if (statuses.some((s) => s === 'running')) return 'running'
  if (statuses.some((s) => s === 'failed' || s === 'error' || s === 'failing')) return 'failed'
  if (statuses.some((s) => s === 'on_hold')) return 'held'
  if (statuses.every((s) => s === 'success')) return 'success'
  if (statuses.some((s) => s === 'canceled')) return 'stopped'
  return 'unknown'
}

/** Time-based estimate from Jenkins' own expected duration; capped below 100
 *  so an overrunning build never reads as done. */
export function jenkinsProgress(
  body: { building?: boolean; timestamp?: number; estimatedDuration?: number },
  now: number
): number | undefined {
  if (!body.building || !body.timestamp || !body.estimatedDuration || body.estimatedDuration <= 0) {
    return undefined
  }
  const pct = Math.floor(((now - body.timestamp) / body.estimatedDuration) * 100)
  return Math.max(0, Math.min(99, pct))
}

/** Finished share of a running run's jobs, e.g. 3 of 7 → { progress: 42, detail: '3/7 jobs' }. */
export function jobProgress(
  statuses: (string | undefined)[],
  isDone: (status: string | undefined) => boolean
): { progress: number; detail: string } | undefined {
  if (statuses.length === 0) return undefined
  const done = statuses.filter(isDone).length
  return {
    progress: Math.min(99, Math.floor((done / statuses.length) * 100)),
    detail: `${done}/${statuses.length} jobs`
  }
}

const CIRCLE_PENDING = new Set(['running', 'queued', 'not_running', 'blocked', 'on_hold'])
export const circleJobDone = (s: string | undefined): boolean => !!s && !CIRCLE_PENDING.has(s)
export const actionsJobDone = (s: string | undefined): boolean => s === 'completed'

/** Bitbucket commit statuses (Jenkins, CircleCI, Pipelines all report here), newest first:
 *  any failure wins, then anything still running, then an aborted build, then all passed. */
export function bitbucketStatusesCi(body: unknown): BoardCi | null {
  const all = (
    (body as { values?: { state?: string; name?: string; url?: string }[] }).values ?? []
  ).filter((r) => r.state && r.url)
  // Device Farm posts a row per device plus a final verdict, all linking the same run: newest wins
  const seen = new Set<string>()
  const rows = all.filter((r) => !seen.has(r.url!) && !!seen.add(r.url!))
  if (!rows.length) return null
  const pick = (state: string): (typeof rows)[number] | undefined =>
    rows.find((r) => r.state === state)
  const failed = pick('FAILED')
  const running = pick('INPROGRESS')
  const stopped = pick('STOPPED')
  const row = failed ?? running ?? stopped ?? rows[0]
  const state: CiState = failed ? 'failed' : running ? 'running' : stopped ? 'stopped' : 'success'
  return { state, url: row.url!, name: row.name || 'build' }
}

/** GitHub's statusCheckRollup state for a PR's head commit. */
export function githubRollupCi(state: string | null | undefined, prUrl: string): BoardCi | null {
  if (!state) return null
  const map: Record<string, CiState> = {
    SUCCESS: 'success',
    FAILURE: 'failed',
    ERROR: 'failed',
    PENDING: 'running',
    EXPECTED: 'running'
  }
  return { state: map[state] ?? 'unknown', url: `${prUrl}/checks`, name: 'checks' }
}
