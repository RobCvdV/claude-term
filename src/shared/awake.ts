/** /ct-awake never holds the Mac longer than this. */
export const AWAKE_MAX_MS = 24 * 3600_000

/**
 * When `/ct-awake <arg>` ends: a clock time (`19:00`, `7.30`) is its next
 * occurrence, a span (`2h`, `90m`, `1h30m`) counts from now. Null for anything
 * else, a bare number too: `2` could mean either.
 */
export function parseAwakeUntil(arg: string, now = new Date()): number | null {
  const s = arg.trim().toLowerCase()
  const clock = /^(\d{1,2})[:.](\d{2})$/.exec(s)
  if (clock) {
    const h = Number(clock[1])
    const m = Number(clock[2])
    if (h > 23 || m > 59) return null
    const at = new Date(now)
    at.setHours(h, m, 0, 0)
    if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1)
    return at.getTime()
  }
  const span = /^(?:(\d+)h)?(?:(\d+)m)?$/.exec(s.replace(/\s+/g, ''))
  if (!span || (!span[1] && !span[2])) return null
  const ms = (Number(span[1] ?? 0) * 60 + Number(span[2] ?? 0)) * 60_000
  return ms > 0 && ms <= AWAKE_MAX_MS ? now.getTime() + ms : null
}

/** "19:00", or "tomorrow 02:00". */
export function describeUntil(until: number, now = new Date()): string {
  const at = new Date(until)
  const hm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
  return at.toDateString() === now.toDateString() ? hm : `tomorrow ${hm}`
}
