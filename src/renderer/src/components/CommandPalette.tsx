import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  ActivityState,
  BranchHistoryEntry,
  TabId,
  TabInfo,
  TabStatus
} from '../../../shared/types'
import { bestScore } from '../palette-match'
import { agoLabel, branchKey, rankBranches } from '../branch-recall'
import { needsInput } from '../attention'
import type { SessionMatch } from 'claude-term-protocol'
import { ticketOf } from '../../../shared/session-ticket'

export interface PaletteAction {
  id: string
  label: string
  /** right-aligned keyboard-shortcut hint */
  shortcut?: string
  run: () => void
}

interface Props {
  tabs: TabInfo[]
  statuses: Record<TabId, TabStatus | null>
  activeId: TabId | null
  actions: PaletteAction[]
  branches: BranchHistoryEntry[]
  onSelectTab: (tabId: TabId) => void
  /** start a session in a new worktree of the active tab's repo; absent outside a repo */
  onWorktree?: (target: string) => void
  /** sessions, open or ended, by name, earlier name, ticket or folder */
  findSessions?: (query: string) => Promise<SessionMatch[]>
  /** reopen an ended session in a new tab */
  onResume?: (session: SessionMatch) => void
  onClose: () => void
}

/** A query that could name a branch or a ticket. */
const REF_RE = /^[\w./-]+$/

interface Item {
  key: string
  kind: 'tab' | 'action' | 'branch' | 'session'
  label: string
  detail?: string
  shortcut?: string
  dot?: string
  run: () => void
}

function dotFor(status: TabStatus | null | undefined): string {
  if (status?.activity === 'exited') return 'dot exited'
  if (!status?.claudeActive) return 'dot terminal'
  const map: Partial<Record<ActivityState, string>> = {
    busy: 'dot busy',
    'needs-attention': 'dot attention',
    idle: 'dot idle'
  }
  return map[status.activity] ?? 'dot idle'
}

/** ⌘K palette: fuzzy-jump to a tab (by title/folder/branch), recall a recently
 *  worked-on branch (Enter copies its name), or run an app action. */
export function CommandPalette({
  tabs,
  statuses,
  activeId,
  actions,
  branches,
  onSelectTab,
  onWorktree,
  findSessions,
  onResume,
  onClose
}: Props): React.JSX.Element {
  const [query, setQueryState] = useState('')
  const [selected, setSelected] = useState(0)
  const setQuery = (q: string): void => {
    setQueryState(q)
    setSelected(0) // new filter → highlight back to the top hit
  }
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => inputRef.current?.focus(), [])

  // the session index is searched in main: ended sessions, and open ones by an earlier name
  const [results, setResults] = useState<SessionMatch[]>([])
  const found = useMemo(() => (query.trim() ? results : []), [query, results])
  useEffect(() => {
    if (!query.trim() || !findSessions) return
    let stale = false
    void findSessions(query).then((list) => {
      if (!stale) setResults(list)
    })
    return () => {
      stale = true
    }
  }, [query, findSessions])

  const items = useMemo((): Item[] => {
    const tabItems: (Item & { score: number })[] = []
    for (const tab of tabs) {
      const st = statuses[tab.tabId]
      const folder = st?.cwd?.split('/').filter(Boolean).pop() ?? ''
      const branch = st?.git?.branch ?? ''
      const ticket = ticketOf(st?.git)
      const byIndex = found.some((m) => m.tabId === tab.tabId)
      const score =
        bestScore(query, [tab.title, folder, branch, ticket?.key ?? '', ticket?.title ?? '']) ??
        (byIndex ? 0 : null)
      if (score === null) continue
      tabItems.push({
        key: `tab:${tab.tabId}`,
        kind: 'tab',
        label: tab.title,
        // folder is usually the title already — only show it when it adds info
        detail: [folder === tab.title ? '' : folder, branch].filter(Boolean).join(' · '),
        dot: dotFor(st),
        // waiting tabs surface first so the palette doubles as the attention list
        score: score + (needsInput(st) ? 100 : 0) + (tab.tabId === activeId ? -0.5 : 0),
        run: () => onSelectTab(tab.tabId)
      })
    }
    tabItems.sort((a, b) => b.score - a.score)
    const sessionItems: Item[] = found
      .filter((m) => !m.tabId && onResume)
      .map((m) => ({
        key: `session:${m.sessionId}`,
        kind: 'session',
        label: m.name,
        detail: [
          m.ticket ? [m.ticket.key, m.ticket.title].filter(Boolean).join(' ') : m.branch,
          m.folders[0]?.split('/').filter(Boolean).pop(),
          agoLabel(m.lastActive)
        ]
          .filter(Boolean)
          .join(' · '),
        shortcut: '⏎ resume',
        run: () => onResume?.(m)
      }))
    const actionItems: (Item & { score: number })[] = []
    for (const a of actions) {
      const score = bestScore(query, [a.label])
      if (score === null) continue
      actionItems.push({ key: `act:${a.id}`, kind: 'action', score, ...a })
    }
    if (query) actionItems.sort((a, b) => b.score - a.score)
    // branches currently on an open tab are covered by their tab row above
    const openKeys = new Set<string>()
    for (const tab of tabs) {
      const st = statuses[tab.tabId]
      if (st?.git?.branch) openKeys.add(branchKey(st.cwd, st.git.branch))
      for (const repo of st?.extraRepos ?? []) openKeys.add(branchKey(repo.root, repo.git.branch))
    }
    const branchItems: Item[] = rankBranches(query, branches, openKeys).map((entry) => ({
      key: `branch:${entry.root}:${entry.branch}`,
      kind: 'branch',
      label: entry.branch,
      detail: [entry.root.split('/').filter(Boolean).pop(), agoLabel(entry.lastUsed)]
        .filter(Boolean)
        .join(' · '),
      shortcut: '⏎ copy',
      run: () => void navigator.clipboard.writeText(entry.branch)
    }))
    const target = query.trim()
    const worktreeItems: Item[] =
      onWorktree && REF_RE.test(target)
        ? [
            {
              key: 'worktree',
              kind: 'action',
              label: `New session in a worktree on ${target}`,
              detail: statuses[activeId ?? '']?.cwd?.split('/').filter(Boolean).pop(),
              run: () => onWorktree(target)
            }
          ]
        : []
    return [...tabItems, ...sessionItems, ...branchItems, ...actionItems, ...worktreeItems]
  }, [tabs, statuses, activeId, actions, branches, query, onSelectTab, found, onResume, onWorktree])

  // the list can shrink under the highlight (e.g. a status change) — clamp it
  const sel = Math.min(selected, Math.max(0, items.length - 1))

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${sel}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  const pick = (item: Item): void => {
    onClose()
    item.run()
  }

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div className="palette-panel" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="palette-input"
          value={query}
          placeholder="Jump to a tab or session, recall a branch, or run a command…"
          spellCheck={false}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose()
            else if (e.key === 'Enter') {
              if (items[sel]) pick(items[sel])
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              const delta = e.key === 'ArrowDown' ? 1 : -1
              setSelected((items.length + sel + delta) % Math.max(1, items.length))
            }
          }}
        />
        <div className="palette-list" ref={listRef}>
          {items.map((item, index) => (
            <div
              key={item.key}
              data-index={index}
              className={`palette-item ${index === sel ? 'selected' : ''}`}
              onMouseMove={() => setSelected(index)}
              onClick={() => pick(item)}
            >
              {item.kind === 'tab' ? (
                <span className={item.dot} />
              ) : item.kind === 'branch' ? (
                <span className="palette-action-mark">⎇</span>
              ) : item.kind === 'session' ? (
                <span className="palette-action-mark">↻</span>
              ) : (
                <span className="palette-action-mark">›</span>
              )}
              <span className="palette-label">{item.label}</span>
              {item.detail && <span className="palette-detail">{item.detail}</span>}
              {item.shortcut && <span className="palette-shortcut">{item.shortcut}</span>}
            </div>
          ))}
          {items.length === 0 && <div className="palette-empty">No matches</div>}
        </div>
      </div>
    </div>
  )
}
