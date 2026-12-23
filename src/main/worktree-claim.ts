/** Worktree folders being changed (no end) or handed to a session, until when. */
const claims = new Map<string, number>()
/** the session's tab is there by then */
const HANDOVER_MS = 2 * 60_000

const covers = (dir: string, path: string): boolean => path === dir || path.startsWith(dir + '/')
const claimed = (path: string): boolean =>
  [...claims].some(([dir, until]) => until > Date.now() && covers(dir, path))

/** Take `dir` to change it; false when someone else has it. */
export function claim(dir: string): boolean {
  if (claimed(dir)) return false
  claims.set(dir, Infinity)
  return true
}

export const release = (dir: string): void => void claims.delete(dir)

/** A session is about to start in `dir`; false when it is being changed right now. */
export function handOver(dir: string, own = false): boolean {
  if (!own && claims.get(dir) === Infinity) return false
  claims.set(dir, Date.now() + HANDOVER_MS)
  return true
}

/** The session's tab is there: from now on that tells the folder is in use. */
export function arrived(path: string): void {
  for (const [dir, until] of claims) if (until !== Infinity && covers(dir, path)) claims.delete(dir)
}

/** tabs come back one by one after a launch */
const RESTORE_MS = 5 * 60_000
let expected: { folders: string[]; until: number } = { folders: [], until: 0 }

/** Folders of the tabs this launch restores. */
export function expectTabs(folders: string[]): void {
  expected = { folders, until: Date.now() + RESTORE_MS }
}

/** Whether `dir` is spoken for without a tab showing it yet. */
export const isReserved = (dir: string): boolean =>
  claimed(dir) || (Date.now() < expected.until && expected.folders.some((f) => covers(dir, f)))
