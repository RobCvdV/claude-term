import type { TabStatus } from '../../shared/types'
import { folderTitle } from '../../shared/status-folders'
import { sessionSubtitle } from '../../shared/session-ticket'
import { workName } from '../../shared/project-colors'

/** The small line under a tab's title: its ticket, else its branch. */
export function tabSubtitle(status: TabStatus | null | undefined): string {
  return sessionSubtitle(status?.git)
}

/** What a tab is still running outside a turn, as one short line, or ''. */
export function runningSummary(status: TabStatus | null | undefined): string {
  const running = status?.running ?? []
  if (running.length === 0) return ''
  const first = running[0].label
  return running.length === 1 ? `▶ ${first}` : `▶ ${first} +${running.length - 1}`
}

/** One-line title combining a tab's title with its subtitle — used for the
 *  docs window's OS title so it's identifiable as belonging to that tab. */
export function composeWindowTitle(title: string, status: TabStatus | null | undefined): string {
  const subtitle = tabSubtitle(status)
  return subtitle ? `${title} — ${subtitle}` : title
}

/** The live session's name, which every app shows; null for a plain terminal. */
export function sessionTitle(status: TabStatus | null | undefined): string | null {
  return (status?.claudeActive && status.sessionName) || null
}

/** A tab's title when it has no session name and the user hasn't renamed it: "Work N"
 *  outside the known projects, else a session's home folder while claude runs, otherwise
 *  the folder its shell is in. */
export function autoTabTitle(
  status: TabStatus | null | undefined,
  shellCwd?: string,
  work?: number
): string {
  if (work) return workName(work)
  const dir = status?.claudeActive ? status.cwd : (shellCwd ?? status?.cwd ?? '')
  return folderTitle(dir)
}

/** The folder in an OSC 7 report (`file://host/path`), or null if it isn't one. */
export function cwdFromOsc7(data: string): string | null {
  const m = /^file:\/\/[^/]*(\/.*)$/.exec(data)
  if (!m) return null
  try {
    return decodeURIComponent(m[1])
  } catch {
    return m[1]
  }
}
