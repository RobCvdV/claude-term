import { closeSync, existsSync, openSync, readSync, statSync } from 'fs'
import { homedir } from 'os'
import { extname, isAbsolute, join, resolve } from 'path'
import { isBinaryImage } from '../shared/preview-kind'

/** /ct-edit: any file, in the file window's editor. */

/** Past this the editor isn't the tool for it; Loggy is. */
export const MAX_OPEN_BYTES = 20 * 1024 * 1024
const SNIFF_BYTES = 8 * 1024
/** where Loggy is looked for, by full path: a debug build elsewhere must not start */
export const LOGGY_PATHS = ['/Applications/Loggy.app', join(homedir(), 'Applications', 'Loggy.app')]

export type EditPlan =
  | { kind: 'usage' }
  | { kind: 'missing'; path: string }
  | { kind: 'dir'; path: string }
  | { kind: 'tooBig'; path: string; size: number }
  | { kind: 'loggy'; path: string }
  | { kind: 'edit'; path: string; line: number; column?: number; text: boolean }

export interface EditArgs {
  /** the path as typed: relative to one of `roots`, `~/…` or absolute */
  arg: string
  /** the tab's folder first, then its added ones */
  roots: string[]
  /** Loggy is installed */
  loggy: boolean
  home?: string
}

/** What `/ct-edit <arg>` should do. `--editor` keeps a .log in the editor. */
export function planEdit({ arg, roots, loggy, home = homedir() }: EditArgs): EditPlan {
  let rest = arg.trim()
  const forceEditor = /^--editor(\s|$)/.test(rest)
  if (forceEditor) rest = rest.slice('--editor'.length).trim()
  rest = unquote(rest)
  if (!rest) return { kind: 'usage' }

  const found = locate(rest, roots, home)
  if (!found) return { kind: 'missing', path: rest }
  const { path, line, column } = found
  const stat = statSync(path)
  if (stat.isDirectory()) return { kind: 'dir', path }
  if (loggy && !forceEditor && extname(path).toLowerCase() === '.log')
    return { kind: 'loggy', path }
  if (stat.size > MAX_OPEN_BYTES) return { kind: 'tooBig', path, size: stat.size }
  return {
    kind: 'edit',
    path,
    line: line ?? 1,
    ...(column ? { column } : {}),
    text: isBinaryImage(path) || looksLikeText(path)
  }
}

function unquote(s: string): string {
  const m = /^(['"])(.*)\1$/.exec(s)
  return m ? m[2] : s
}

/** The file as typed, or with a `:line[:col]` taken off the end. */
function locate(
  typed: string,
  roots: string[],
  home: string
): { path: string; line?: number; column?: number } | null {
  const whole = existing(typed, roots, home)
  if (whole) return { path: whole }
  const m = /^(.+?):(\d+)(?::(\d+))?$/.exec(typed)
  const path = m && existing(m[1], roots, home)
  if (!m || !path) return null
  return { path, line: Number(m[2]), ...(m[3] ? { column: Number(m[3]) } : {}) }
}

function existing(typed: string, roots: string[], home: string): string | null {
  const candidates =
    typed === '~' || typed.startsWith('~/')
      ? [join(home, typed.slice(1))]
      : isAbsolute(typed)
        ? [resolve(typed)]
        : roots.map((root) => resolve(root, typed))
  return candidates.find((c) => existsSync(c)) ?? null
}

/** No NUL byte and valid UTF-8 in the first few KB. */
export function looksLikeText(path: string): boolean {
  let fd: number | null = null
  try {
    fd = openSync(path, 'r')
    const buf = Buffer.alloc(SNIFF_BYTES)
    const n = readSync(fd, buf, 0, SNIFF_BYTES, 0)
    const head = buf.subarray(0, n)
    if (head.includes(0)) return false
    // streaming: a character cut off at the end of the sniff isn't an error
    new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true })
    return true
  } catch {
    return false
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

/** Single quotes for a shell line. */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}
