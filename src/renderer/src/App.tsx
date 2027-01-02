import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AppSettings,
  BranchHistoryEntry,
  TabLaunch,
  DocGroup,
  DocTarget,
  HandoffTarget,
  HelpSection,
  PersistedSession,
  PersistedTab,
  TabHandoff,
  TabId,
  TabInfo,
  TabStatus
} from '../../shared/types'
import { TabBar } from './components/TabBar'
import { TerminalPane } from './components/TerminalPane'
import { StatusBar } from './components/StatusBar'
import { PromptBox, PromptBoxHandle } from './components/PromptBox'
import { ActivityOverview } from './components/ActivityOverview'
import { CommandPalette, type PaletteAction } from './components/CommandPalette'
import { CompanionPanel } from './components/CompanionPanel'
import { HelpOverlay } from './components/HelpOverlay'
import { SettingsPanel } from './components/SettingsPanel'
import { autoTabTitle, composeWindowTitle, sessionTitle } from './tab-title'
import type { TabLook } from '../../shared/project-colors'
import { WINDOW_KIND, windowTitle } from '../../shared/window-titles'
import { insertIndexAt, moveItem, tabCenters } from './tab-reorder'
import { needsInput, nextAttentionTab } from './attention'
import { closeTabConfirmMessage } from './close-guard'
import { UpdateProgress } from './components/UpdateProgress'
import { persistedSessionOf, type RestoredSession } from './session-persist'
import { forgetPromptHistory, persistedHistoryFor, restorePromptHistory } from './prompt-history'
import { forgetDraft, persistedDraftFor, restoreDraft } from './prompt-drafts'
import { setUiKeys } from './ui-keys'
import {
  disposeTerm,
  focusTerm,
  getTerm,
  primeTerm,
  serializeTerm,
  setTerminalEscapeHandler,
  setTerminalFocusToggleHandler,
  setTerminalCwdHandler,
  setTerminalEditingMode,
  terminalAtNormalInput,
  visibleScreen
} from './term-registry'
import {
  focusForTab,
  focusOnStatusChange,
  focusOnTerminalEscape,
  focusStateOf,
  type FocusState,
  type FocusTarget
} from './focus-policy'

// Turn a dropped NON-image file's path into the text submitted to claude: an
// @-mention (@relative inside the cwd, @absolute otherwise) — the form Claude
// Code parses to reference/attach the file. A path with whitespace can't ride
// an @-mention (parsing stops at the space), so it falls back to a quoted path
// Claude reads with its own tools.
function promptTokenForPath(path: string, cwd?: string): string {
  if (/\s/.test(path)) return `"${path}"`
  const rel =
    cwd && path.startsWith(cwd.replace(/\/+$/, '') + '/')
      ? path.slice(cwd.replace(/\/+$/, '').length + 1)
      : null
  return `@${rel ?? path}`
}

// Images take a different route than @-mentions: Claude Code auto-detects an
// absolute image path in pasted input and turns it into its own [Image #N]
// attachment, reading the bytes itself. We mirror exactly what a native macOS
// terminal drag inserts — the absolute path with shell-special chars (spaces
// included) backslash-escaped — so that detector fires the same way.
function imageMentionForPath(path: string): string {
  return path.replace(/[^A-Za-z0-9_\-./]/g, (c) => `\\${c}`)
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|tiff?|avif|ico)$/i
function isImagePath(path: string): boolean {
  return IMAGE_EXT_RE.test(path)
}

// plain-terminal drops mimic a normal terminal: type the shell-escaped path
function shellEscape(path: string): string {
  return /[^A-Za-z0-9_\-./]/.test(path) ? `'${path.replace(/'/g, `'\\''`)}'` : path
}

/** `map` with this tab's value; null takes it out. The same object when nothing changes. */
function withValue<T>(map: Record<TabId, T>, tabId: TabId, value: T | null): Record<TabId, T> {
  if ((map[tabId] ?? null) === value) return map
  const next = { ...map }
  if (value === null) delete next[tabId]
  else next[tabId] = value
  return next
}

const TYPING_KEYS = new Set(['Backspace', 'Delete', 'Enter'])

export default function App(): React.JSX.Element {
  const [tabs, setTabs] = useState<TabInfo[]>([])
  const [activeId, setActiveId] = useState<TabId | null>(null)
  const [statuses, setStatuses] = useState<Record<TabId, TabStatus | null>>({})
  const [colors, setColors] = useState<Record<TabId, string>>({})
  const [workNumbers, setWorkNumbers] = useState<Record<TabId, number>>({})
  const [dropTarget, setDropTarget] = useState<'prompt' | 'terminal' | null>(null)
  const [showActivity, setShowActivity] = useState(false)
  const [showPalette, setShowPalette] = useState(false)
  // recent-branch history for the palette, refreshed each time it opens
  const [recentBranches, setRecentBranches] = useState<BranchHistoryEntry[]>([])
  const [showSettings, setShowSettings] = useState(false)
  const [showCompanion, setShowCompanion] = useState(false)
  // help overlay: which section to show, or null when closed (Help menu / ⌘/)
  const [helpSection, setHelpSection] = useState<HelpSection | null>(null)
  // per-tab ⌘F counter: >0 shows the find bar, each bump refocuses its input
  const [searchNonces, setSearchNonces] = useState<Record<TabId, number>>({})
  // version of a downloaded update waiting to install (drives the header pill)
  const [updateVersion, setUpdateVersion] = useState<string | null>(null)
  // ⌘1–9 / ⌘[ ⌘] stay in this window (else they number every window's tabs)
  const [tabKeysPerWindow, setTabKeysPerWindow] = useState(true)
  const [promptBox, setPromptBox] = useState(false)
  const promptBoxRef = useRef(false)
  const promptRefs = useRef(new Map<TabId, PromptBoxHandle>())
  const manualTitles = useRef(new Set<TabId>())
  // What the persisted session said each restored tab was hosting. Kept as the
  // fallback for a tab that never got a session of its own this run, so a revive
  // that didn't come up (daemon busy, transcript briefly unreadable, claude
  // missing) stays retryable next launch. Without it one bad launch was
  // permanent loss: the tab persisted `null`/false over its own id and the
  // launch after that had nothing left to resume.
  const lastKnown = useRef(new Map<TabId, RestoredSession>())

  useEffect(() => {
    return window.claudeTerm.onStatusUpdate((status) => {
      setStatuses((prev) => ({ ...prev, [status.tabId]: status }))
    })
  }, [])

  // Latest-value mirrors, read from callbacks and rAF that outlive the render
  // they were created in. Synced from an effect (never during render) and
  // declared before every consumer effect, so those see the current values.
  const activeIdRef = useRef(activeId)
  const statusesRef = useRef(statuses)
  const tabsRef = useRef(tabs)
  const colorsRef = useRef(colors)
  const workNumbersRef = useRef(workNumbers)
  useEffect(() => {
    activeIdRef.current = activeId
    statusesRef.current = statuses
    tabsRef.current = tabs
    colorsRef.current = colors
    workNumbersRef.current = workNumbers
    // exposed for scripted E2E testing (CDP) — harmless at runtime
    ;(window as unknown as Record<string, unknown>).__activeTabId = activeId
  })
  useEffect(
    () => window.claudeTerm.onUiKeys((tabId, state, draft) => setUiKeys(tabId, state, draft)),
    []
  )
  // where focus actually lands, logged next to the term-bridge mod's events
  useEffect(() => {
    let last = ''
    const onFocusIn = (e: FocusEvent): void => {
      const el = e.target instanceof Element ? e.target : null
      const target = el?.closest('.term-container')
        ? 'terminal'
        : el?.closest('.editor-host')
          ? 'box'
          : 'other'
      const tabId = activeIdRef.current
      if (!tabId || target === last) return
      last = target
      window.claudeTerm.logFocus(tabId, target)
    }
    document.addEventListener('focusin', onFocusIn)
    return () => document.removeEventListener('focusin', onFocusIn)
  }, [])
  // gate persistence until the initial restore finishes, so an early save can't
  // clobber the saved session with an empty/partial tab list
  const restoredRef = useRef(false)

  // A tab's look comes from the project its folder is in. It follows cwd, as a
  // tab adopts its session's folder after it was made.
  const lookReadFor = useRef(new Map<TabId, string>())
  const applyLook = useCallback((tabId: TabId, { color, work }: TabLook): void => {
    setColors((prev) => withValue(prev, tabId, color))
    setWorkNumbers((prev) => withValue(prev, tabId, work))
  }, [])
  const readLook = useCallback(
    (tabId: TabId, cwd: string): void => {
      void window.claudeTerm.tabLook(tabId).then((look) => {
        // closed, or in another folder by now
        if (lookReadFor.current.get(tabId) === cwd) applyLook(tabId, look)
      })
    },
    [applyLook]
  )
  useEffect(() => {
    for (const [tabId, status] of Object.entries(statuses)) {
      const cwd = status?.cwd
      if (!cwd || lookReadFor.current.get(tabId) === cwd) continue
      lookReadFor.current.set(tabId, cwd)
      readLook(tabId, cwd)
    }
  }, [statuses, readLook])
  // a project's colour changed: its other tabs, in every window, follow
  useEffect(
    () =>
      window.claudeTerm.onAppSettings(() => {
        for (const [tabId, cwd] of lookReadFor.current) readLook(tabId, cwd)
      }),
    [readLook]
  )

  // The one place focus actually moves. Every decision comes from focus-policy.
  // without a prompt box, the terminal is where you type
  const applyFocus = (tabId: TabId, target: FocusTarget): void => {
    if (target === 'box' && promptBoxRef.current) promptRefs.current.get(tabId)?.focus()
    else if (target !== 'none') focusTerm(tabId)
  }

  // Put focus where it's most useful for the tab's *current* state. Deferred a
  // frame so it lands after the DOM change that prompted it (tab switch, an
  // overlay closing) — otherwise the element we focus may not be visible yet.
  const restoreFocus = useCallback((tabId: TabId): void => {
    requestAnimationFrame(() => {
      const target = focusForTab(focusStateOf(statusesRef.current[tabId]))
      if (target === 'box' && promptBoxRef.current) promptRefs.current.get(tabId)?.focus()
      else focusTerm(tabId)
    })
  }, [])

  // a dialog (permission prompt / question picker) appeared: focus the active
  // tab's terminal so arrows+Enter work immediately. Never steal across tabs.
  // CiFailed is informational (a build broke) — it must not move focus.
  useEffect(() => {
    return window.claudeTerm.onAttention((tabId, hookEvent) => {
      if (hookEvent === 'CiFailed') return
      if (tabId === activeIdRef.current) focusTerm(tabId)
    })
  }, [])

  // an update finished downloading — surface the header pill (null withdraws it
  // again when a newer release turned up and that download became obsolete)
  useEffect(() => {
    void window.claudeTerm.pendingUpdate().then((v) => v && setUpdateVersion(v))
    return window.claudeTerm.onUpdateDownloaded((version) => setUpdateVersion(version))
  }, [])

  useEffect(() => {
    const apply = (s: AppSettings): void => {
      setTabKeysPerWindow(s.tabKeysPerWindow)
      setPromptBox(s.promptBox)
    }
    void window.claudeTerm.appSettings().then(apply)
    return window.claudeTerm.onAppSettings(apply)
  }, [])

  // the menu's Settings… (⌘,); again while open closes it
  useEffect(() => {
    return window.claudeTerm.onShowSettings(() =>
      setShowSettings((v) => {
        if (v && activeIdRef.current) restoreFocus(activeIdRef.current)
        return !v
      })
    )
  }, [restoreFocus])

  // Help menu (or its ⌘/ accelerator) picked a section; the same section
  // again (⌘/ with the overlay open) toggles it closed, like Esc
  useEffect(() => {
    return window.claudeTerm.onShowHelp((section) =>
      setHelpSection((prev) => {
        if (prev !== section) return section
        const tabId = activeIdRef.current
        if (tabId) restoreFocus(tabId)
        return null
      })
    )
  }, [restoreFocus])

  // A live session shows its name. Otherwise an untouched tab is named after its
  // folder: a session's home while claude runs, else wherever the shell has cd'd
  // to. Terminal titles are ignored.
  const [shellCwds, setShellCwds] = useState<Record<TabId, string>>({})
  useEffect(() => {
    setTerminalCwdHandler((tabId, cwd) =>
      setShellCwds((prev) => (prev[tabId] === cwd ? prev : { ...prev, [tabId]: cwd }))
    )
  }, [])
  useEffect(() => {
    setTabs((prev) => {
      let changed = false
      const next = prev.map((t) => {
        const status = statuses[t.tabId]
        if (!status) return t
        const named = sessionTitle(status)
        if (!named && manualTitles.current.has(t.tabId)) return t
        const title = named ?? autoTabTitle(status, shellCwds[t.tabId], workNumbers[t.tabId])
        if (!title || title === t.title) return t
        changed = true
        return { ...t, title }
      })
      return changed ? next : prev
    })
  }, [statuses, shellCwds, workNumbers])

  // on tab switch, put focus where it's most useful for the tab we land on
  useEffect(() => {
    if (!activeId) return
    const raf = requestAnimationFrame(() => {
      applyFocus(activeId, focusForTab(focusStateOf(statusesRef.current[activeId])))
    })
    return () => cancelAnimationFrame(raf)
  }, [activeId])

  // React to claude session start/stop, dialogs and turn completion.
  const prevFocusStateRef = useRef<Record<TabId, FocusState>>({})
  useEffect(() => {
    for (const [tabId, status] of Object.entries(statuses)) {
      const next = focusStateOf(status)
      if (!next) continue
      const prev = prevFocusStateRef.current[tabId] ?? null
      prevFocusStateRef.current[tabId] = next
      applyFocus(tabId, focusOnStatusChange(prev, next, tabId === activeIdRef.current))
    }
  }, [statuses])

  // Esc in the terminal dismisses a client-side overlay (/usage, /config, …) and
  // should hand focus back to the box (see focusOnTerminalEscape). At the plain
  // prompt there is nothing to dismiss — Esc belongs to Claude Code (double-Esc
  // rewind), so focus stays in the terminal. The handler runs before the PTY
  // redraws, so the scrape sees the pre-Esc screen. The delay lets the overlay
  // finish closing before we take focus.
  useEffect(() => {
    setTerminalEscapeHandler((tabId) => {
      if (tabId !== activeIdRef.current) return
      if (focusOnTerminalEscape(focusStateOf(statusesRef.current[tabId])) !== 'box') return
      if (terminalAtNormalInput(tabId)) return
      setTimeout(() => {
        if (activeIdRef.current !== tabId) return
        applyFocus(tabId, focusOnTerminalEscape(focusStateOf(statusesRef.current[tabId])))
      }, 120)
    })
  }, [])

  useEffect(() => {
    setTerminalEditingMode((tabId) =>
      promptBoxRef.current ? null : statusesRef.current[tabId]?.claudeActive ? 'claude' : 'shell'
    )
  }, [])
  // the box went away: its focus goes to the terminal
  useEffect(() => {
    promptBoxRef.current = promptBox
    if (!promptBox && activeIdRef.current) focusTerm(activeIdRef.current)
  }, [promptBox])

  // ⌥Tab in the terminal takes focus back to the prompt box, the other half of
  // the box's own ⌥Tab. Unlike every rule in focus-policy this is the user
  // saying where focus goes, so it ignores the tab's state entirely — the only
  // reason to decline is having no box to focus, which lets the key through to
  // the PTY instead (a plain terminal keeps its old behaviour).
  useEffect(() => {
    setTerminalFocusToggleHandler((tabId) => {
      if (tabId !== activeIdRef.current) return false
      const box = promptRefs.current.get(tabId)
      if (!box) return false
      box.focus()
      return true
    })
  }, [])

  // File drag & drop, window-wide (capture phase beats Monaco's and xterm's own
  // DnD handling, and preventDefault stops Chromium navigating to file:// URLs).
  // With a claude session: insert prompt tokens into the box. Plain terminal:
  // type the shell-escaped path, like dropping onto a normal terminal.
  useEffect(() => {
    const hasFiles = (e: DragEvent): boolean =>
      Array.from(e.dataTransfer?.types ?? []).includes('Files')
    const onDragOver = (e: DragEvent): void => {
      if (!hasFiles(e)) return
      e.preventDefault()
      e.stopPropagation()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
      const st = activeIdRef.current ? statusesRef.current[activeIdRef.current] : null
      setDropTarget(st?.claudeActive ? 'prompt' : 'terminal')
    }
    const onDragLeave = (e: DragEvent): void => {
      // relatedTarget is null when the drag exits the window
      if (!e.relatedTarget) setDropTarget(null)
    }
    const onDrop = (e: DragEvent): void => {
      if (!hasFiles(e)) return
      e.preventDefault()
      e.stopPropagation()
      setDropTarget(null)
      const tabId = activeIdRef.current
      if (!tabId) return
      const paths = Array.from(e.dataTransfer?.files ?? [])
        .map((f) => window.claudeTerm.pathForFile(f))
        .filter(Boolean)
      if (paths.length === 0) return
      const st = statusesRef.current[tabId]
      if (st?.claudeActive && !promptBoxRef.current) {
        // a paste, so Claude Code turns image paths into attachments
        const text = paths.map((p) => (isImagePath(p) ? p : promptTokenForPath(p, st.cwd)))
        getTerm(tabId)?.term.paste(text.join(' ') + ' ')
        focusTerm(tabId)
      } else if (st?.claudeActive) {
        const items = paths.map((p) => {
          const isImage = isImagePath(p)
          return {
            mention: isImage ? imageMentionForPath(p) : promptTokenForPath(p, st.cwd),
            isImage
          }
        })
        promptRefs.current.get(tabId)?.insertAttachments(items)
      } else {
        window.claudeTerm.ptyInput(tabId, paths.map(shellEscape).join(' '))
        focusTerm(tabId)
      }
    }
    window.addEventListener('dragover', onDragOver, true)
    window.addEventListener('dragleave', onDragLeave, true)
    window.addEventListener('drop', onDrop, true)
    return () => {
      window.removeEventListener('dragover', onDragOver, true)
      window.removeEventListener('dragleave', onDragLeave, true)
      window.removeEventListener('drop', onDrop, true)
    }
  }, [])

  const openTab = useCallback(
    async (cwd?: string, launch?: TabLaunch, resume?: string | null): Promise<void> => {
      const tab = await window.claudeTerm.createTab(
        cwd,
        resume ?? undefined,
        undefined,
        undefined,
        launch
      )
      // the developer went elsewhere: another session already writes in that folder
      if (!tab) return
      setTabs((prev) => [...prev, tab])
      setActiveId(tab.tabId)
      const snapshot = await window.claudeTerm.statusSnapshot(tab.tabId)
      setStatuses((prev) => ({ ...prev, [tab.tabId]: snapshot }))
    },
    []
  )

  // "Open in New Tab…" in a folder chip's context menu, or a Work board card's session
  useEffect(() => {
    return window.claudeTerm.onOpenFolderTab(
      (dir, launch, resume) => void openTab(dir, launch, resume)
    )
  }, [openTab])

  // ⌘T opens a plain terminal in the home dir; ⌘O opens one in a chosen folder.
  const newTab = useCallback((): void => void openTab(), [openTab])
  const openFolder = useCallback(async (): Promise<void> => {
    const cwd = await window.claudeTerm.pickFolder()
    if (cwd) await openTab(cwd)
  }, [openTab])

  // Recreate the saved tabs (in order), resuming any that had a live claude
  // session. Colors/titles/prompt history/active tab are restored too.
  const restoreSession = useCallback(async (saved: PersistedSession): Promise<void> => {
    const created: TabInfo[] = []
    const colorInit: Record<TabId, string> = {}
    const workInit: Record<TabId, number> = {}
    const statusInit: Record<TabId, TabStatus | null> = {}
    for (const t of saved.tabs) {
      const resume = t.claudeActive && t.sessionId ? t.sessionId : undefined
      const tab = await window.claudeTerm.createTab(
        t.cwd,
        resume,
        t.addedDirs,
        t.removedDirs,
        undefined,
        { restore: true, work: t.workNumber ? { n: t.workNumber, color: t.color } : undefined }
      )
      if (!tab) continue
      created.push({ ...tab, title: t.title || tab.title })
      lastKnown.current.set(tab.tabId, {
        sessionId: t.sessionId ?? null,
        claudeActive: !!t.claudeActive
      })
      if (t.manualTitle) manualTitles.current.add(tab.tabId)
      if (t.color) colorInit[tab.tabId] = t.color
      if (t.workNumber) workInit[tab.tabId] = t.workNumber
      restorePromptHistory(tab.tabId, t.promptHistory)
      restoreDraft(tab.tabId, t.promptDraft)
      statusInit[tab.tabId] = await window.claudeTerm.statusSnapshot(tab.tabId)
    }
    setTabs(created)
    setColors((prev) => ({ ...prev, ...colorInit }))
    setWorkNumbers((prev) => ({ ...prev, ...workInit }))
    setStatuses((prev) => ({ ...prev, ...statusInit }))
    const active = created[saved.activeIndex] ?? created[0]
    if (active) setActiveId(active.tabId)
  }, [])

  const autoOpened = useRef(false)
  useEffect(() => {
    if (autoOpened.current) return
    autoOpened.current = true
    ;(window as unknown as Record<string, unknown>).__openTab = (cwd?: string) => openTab(cwd)
    void (async () => {
      // This renderer owns no tabs yet, so anything the main process still holds
      // is from a previous load (a reload, HMR in dev, a crash) with its PTY
      // still running. Reap before restoring, or the restore resumes a
      // conversation a second time — two claude processes on one transcript.
      await window.claudeTerm.resetTabs()
      // main decides: this window's saved tabs, a fresh tab, or tabs on their way
      const boot = await window.claudeTerm.boot()
      if (boot.mode === 'restore' && boot.session.tabs.length > 0) {
        await restoreSession(boot.session)
      } else if (boot.mode !== 'adopt') {
        await openTab(boot.mode === 'fresh' ? (boot.cwd ?? undefined) : undefined)
      }
      restoredRef.current = true
    })()
  }, [openTab, restoreSession])

  // One tab as it is saved — and as it travels to another window.
  const persistTab = useCallback((t: TabInfo): PersistedTab => {
    const st = statusesRef.current[t.tabId]
    return {
      cwd: st?.cwd || t.cwd,
      title: t.title,
      manualTitle: manualTitles.current.has(t.tabId),
      color: colorsRef.current[t.tabId],
      workNumber: workNumbersRef.current[t.tabId],
      addedDirs: st?.addedDirs ?? [],
      removedDirs: st?.removedDirs ?? [],
      promptHistory: persistedHistoryFor(t.tabId),
      promptDraft: persistedDraftFor(t.tabId),
      ...persistedSessionOf(st, lastKnown.current.get(t.tabId))
    }
  }, [])

  // Assemble the current session for persistence (reads refs so it's stable).
  const buildPersisted = useCallback(
    (): PersistedSession => ({
      tabs: tabsRef.current.map(persistTab),
      activeIndex: Math.max(
        0,
        tabsRef.current.findIndex((t) => t.tabId === activeIdRef.current)
      )
    }),
    [persistTab]
  )

  // debounced save on any change to the persisted-relevant state
  useEffect(() => {
    if (!restoredRef.current) return
    const id = setTimeout(() => void window.claudeTerm.saveSession(buildPersisted()), 400)
    return () => clearTimeout(id)
  }, [tabs, statuses, colors, workNumbers, activeId, buildPersisted])

  // guarantee the final state is written on quit/reload (async save may not run)
  useEffect(() => {
    const flush = (): void => {
      if (restoredRef.current) window.claudeTerm.saveSessionSync(buildPersisted())
    }
    window.addEventListener('beforeunload', flush)
    return () => window.removeEventListener('beforeunload', flush)
  }, [buildPersisted])

  // Drop a tab from this window — closed, or moved to another one.
  const forgetTab = useCallback((tabId: TabId): void => {
    disposeTerm(tabId)
    setTabs((prev) => {
      const next = prev.filter((t) => t.tabId !== tabId)
      setActiveId((current) => {
        if (current !== tabId) return current
        const idx = prev.findIndex((t) => t.tabId === tabId)
        return next[Math.min(idx, next.length - 1)]?.tabId ?? null
      })
      return next
    })
    setStatuses((prev) => {
      const rest = { ...prev }
      delete rest[tabId]
      return rest
    })
    lookReadFor.current.delete(tabId)
    setColors((prev) => withValue(prev, tabId, null))
    setWorkNumbers((prev) => withValue(prev, tabId, null))
    setShellCwds((prev) => {
      const rest = { ...prev }
      delete rest[tabId]
      return rest
    })
    promptRefs.current.delete(tabId)
    manualTitles.current.delete(tabId)
    lastKnown.current.delete(tabId)
    forgetPromptHistory(tabId)
    forgetDraft(tabId)
  }, [])

  const closing = useRef(new Set<TabId>())
  const closeTab = useCallback(
    async (tabId: TabId): Promise<void> => {
      const confirmMsg = closeTabConfirmMessage(statuses[tabId])
      let remove = false
      if (statuses[tabId]?.cwd.includes('/.worktrees/')) {
        if (closing.current.has(tabId)) return
        closing.current.add(tabId)
        const answer = await window.claudeTerm
          .askClose(tabId, confirmMsg)
          .catch(() => (!confirmMsg || window.confirm(confirmMsg) ? 'close' : 'cancel'))
          .finally(() => closing.current.delete(tabId))
        if (answer === 'cancel') return
        remove = answer === 'remove'
      } else if (confirmMsg && !window.confirm(confirmMsg)) return
      void window.claudeTerm.closeTab(tabId, remove)
      forgetTab(tabId)
    },
    [statuses, forgetTab]
  )

  // Move live tabs to another window. Main holds their output from here on,
  // so what is serialized below is everything this window got.
  const handOffTabs = useCallback(
    async (tabIds: TabId[], target: HandoffTarget): Promise<void> => {
      const moving = tabsRef.current.filter((t) => tabIds.includes(t.tabId))
      if (moving.length === 0) return
      const ids = moving.map((t) => t.tabId)
      await window.claudeTerm.beginHandoff(ids)
      const handoffs: TabHandoff[] = await Promise.all(
        moving.map(async (tab) => ({
          tab,
          saved: persistTab(tab),
          status: statusesRef.current[tab.tabId] ?? null,
          ...(await serializeTerm(tab.tabId))
        }))
      )
      window.claudeTerm.handOff(handoffs, target)
      for (const id of ids) forgetTab(id)
    },
    [persistTab, forgetTab]
  )

  // Tabs arriving from another window: same PTY, same session, rebuilt here.
  const adoptTabs = useCallback((handoffs: TabHandoff[], atX?: number): void => {
    const colorInit: Record<TabId, string> = {}
    const workInit: Record<TabId, number> = {}
    const statusInit: Record<TabId, TabStatus | null> = {}
    for (const { tab, saved, status, screen, cols, rows } of handoffs) {
      primeTerm(tab.tabId, screen, cols, rows)
      lastKnown.current.set(tab.tabId, {
        sessionId: saved.sessionId ?? null,
        claudeActive: !!saved.claudeActive
      })
      if (saved.manualTitle) manualTitles.current.add(tab.tabId)
      if (saved.color) colorInit[tab.tabId] = saved.color
      if (saved.workNumber) workInit[tab.tabId] = saved.workNumber
      restorePromptHistory(tab.tabId, saved.promptHistory)
      restoreDraft(tab.tabId, saved.promptDraft)
      statusInit[tab.tabId] = status
    }
    const arriving = handoffs.map(({ tab, saved }) => ({ ...tab, title: saved.title || tab.title }))
    // dropped on the bar: in the gap it was dropped in, else at the end
    const at = atX === undefined ? null : insertIndexAt(tabCenters(), atX)
    setTabs((prev) => {
      const i = at === null ? prev.length : Math.min(at, prev.length)
      return [...prev.slice(0, i), ...arriving, ...prev.slice(i)]
    })
    setColors((prev) => ({ ...prev, ...colorInit }))
    setWorkNumbers((prev) => ({ ...prev, ...workInit }))
    setStatuses((prev) => ({ ...prev, ...statusInit }))
    const last = handoffs[handoffs.length - 1]
    if (last) setActiveId(last.tab.tabId)
    window.claudeTerm.tabsAdopted(handoffs.map((h) => h.tab.tabId))
  }, [])

  useEffect(() => window.claudeTerm.onAdoptTabs(adoptTabs), [adoptTabs])
  useEffect(
    () =>
      window.claudeTerm.onHandoffAll((windowId) => {
        const all = tabsRef.current.map((t) => t.tabId)
        void handOffTabs(all, { kind: 'window', windowId })
      }),
    [handOffTabs]
  )
  useEffect(
    () =>
      window.claudeTerm.onMoveActiveTab((target) => {
        const id = activeIdRef.current
        if (id) void handOffTabs([id], target)
      }),
    [handOffTabs]
  )
  useEffect(
    () =>
      window.claudeTerm.onActivateTab((tabId) => {
        if (tabsRef.current.some((t) => t.tabId === tabId)) setActiveId(tabId)
      }),
    []
  )

  useEffect(
    () =>
      window.claudeTerm.onCloseTab((tabId) => {
        if (!tabsRef.current.some((t) => t.tabId === tabId)) return
        void window.claudeTerm.closeTab(tabId)
        forgetTab(tabId)
      }),
    [forgetTab]
  )

  // A window whose last tab closed or moved away goes, unless it's the only one.
  const hadTabs = useRef(false)
  useEffect(() => {
    if (tabs.length > 0) hadTabs.current = true
    else if (hadTabs.current && restoredRef.current) window.claudeTerm.windowEmptied()
  }, [tabs.length])

  const renameTab = useCallback((tabId: TabId, title: string): void => {
    manualTitles.current.add(tabId)
    // a live session's name is Claude Code's: every app follows it
    if (statusesRef.current[tabId]?.claudeActive) {
      void window.claudeTerm.renameSession(tabId, title)
    }
    setTabs((prev) => prev.map((t) => (t.tabId === tabId ? { ...t, title } : t)))
  }, [])

  // drag-reorder from the tab bar — the new order also drives the ⌘1..⌘9 shortcuts
  const reorderTabs = useCallback((from: number, to: number): void => {
    setTabs((prev) => moveItem(prev, from, to))
  }, [])

  const restartTab = useCallback((tabId: TabId): void => {
    void window.claudeTerm.restartTab(tabId)
  }, [])

  // /ct-color <name|#hex|off|reset>: main keeps it, for the project or this tab
  const setTabColor = useCallback(
    (tabId: TabId, color: string): void => {
      void window.claudeTerm.setTabColor(tabId, color).then((look) => applyLook(tabId, look))
    },
    [applyLook]
  )

  useEffect(() => window.claudeTerm.onTabColor(setTabColor), [setTabColor])

  // step to the prev/next tab, wrapping around — across windows when set so
  const stepTab = useCallback(
    (delta: number): void => {
      if (!tabKeysPerWindow) {
        window.claudeTerm.stepGlobalTab(delta)
        return
      }
      setActiveId((current) => {
        if (tabs.length === 0) return current
        const idx = tabs.findIndex((t) => t.tabId === current)
        return tabs[(idx + delta + tabs.length) % tabs.length]?.tabId ?? current
      })
    },
    [tabs, tabKeysPerWindow]
  )

  // ⌘⇧A: jump to the next tab blocked on a permission prompt / picker
  const jumpAttention = useCallback((): void => {
    const target = nextAttentionTab(tabs, statuses, activeId)
    if (target) setActiveId(target)
  }, [tabs, statuses, activeId])

  // ⌘F: open (or refocus) the active tab's scrollback search
  const openSearch = useCallback((): void => {
    const tabId = activeIdRef.current
    if (tabId) setSearchNonces((prev) => ({ ...prev, [tabId]: (prev[tabId] ?? 0) + 1 }))
  }, [])
  const closeSearch = useCallback((tabId: TabId): void => {
    setSearchNonces((prev) => ({ ...prev, [tabId]: 0 }))
  }, [])

  const openPalette = useCallback((): void => setShowPalette(true), [])
  useEffect(() => window.claudeTerm.onShowPalette(openPalette), [openPalette])

  useEffect(() => {
    if (showPalette) void window.claudeTerm.recentBranches().then(setRecentBranches)
  }, [showPalette])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!e.metaKey) return
      if (e.key === 't') {
        e.preventDefault()
        newTab()
      } else if (e.key === 'o') {
        e.preventDefault()
        void openFolder()
      } else if (e.key === 'w') {
        e.preventDefault()
        if (activeId) closeTab(activeId)
      } else if (e.key === 'k') {
        // palette toggle (the old ⌘K "focus prompt box" moved to ⌘L)
        e.preventDefault()
        // toggling closed unmounts the focused palette input — put focus back
        if (showPalette && activeId) restoreFocus(activeId)
        setShowPalette((v) => !v)
      } else if (e.key === 'l') {
        e.preventDefault()
        if (activeId) applyFocus(activeId, 'box')
      } else if (e.key === 'f') {
        e.preventDefault()
        openSearch()
      } else if (e.key.toLowerCase() === 'a' && e.shiftKey) {
        e.preventDefault()
        jumpAttention()
      } else if (e.key === '[' || e.key === ']') {
        // ⌘[ / ⌘] walk through tabs (wraps around); ⌘←/⌘→ stay line-start/end
        if (tabs.length === 0) return
        e.preventDefault()
        stepTab(e.key === ']' ? 1 : -1)
      } else if (e.key >= '1' && e.key <= '9') {
        if (!tabKeysPerWindow) {
          e.preventDefault()
          window.claudeTerm.selectGlobalTab(Number(e.key) - 1)
          return
        }
        const tab = tabs[Number(e.key) - 1]
        if (tab) {
          e.preventDefault()
          setActiveId(tab.tabId)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    tabs,
    activeId,
    newTab,
    openFolder,
    closeTab,
    stepTab,
    jumpAttention,
    openSearch,
    showPalette,
    restoreFocus,
    tabKeysPerWindow
  ])

  const activeStatus = activeId ? (statuses[activeId] ?? null) : null
  const showClaudeUi = !!activeStatus?.claudeActive
  const activeTitle = tabs.find((t) => t.tabId === activeId)?.title ?? ''

  // main numbers and cycles tabs across windows from what each one reports, and
  // Mission control lists them
  useEffect(() => {
    window.claudeTerm.reportTabs(
      tabs.map((t) => ({ ...t, color: colors[t.tabId] })),
      activeId,
      activeTitle
    )
  }, [tabs, colors, activeId, activeTitle])

  // Claudia keeps quiet about the session you're typing in; only that a key went, never which
  useEffect(() => {
    let last = 0
    const onKey = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || !(e.key.length === 1 || TYPING_KEYS.has(e.key))) return
      const now = Date.now()
      if (now - last < 1_000) return
      last = now
      window.claudeTerm.reportTyping()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  // The OS window title. It leads with the fixed kind so switchers and window
  // managers can find this window by title, then names the tab it is showing
  // and any overlay that owns it (the help overlay lives in this window rather
  // than one of its own).
  useEffect(() => {
    document.title = windowTitle(
      WINDOW_KIND.main,
      composeWindowTitle(activeTitle, activeStatus),
      helpSection ? 'Help' : null
    )
  }, [activeTitle, activeStatus, helpSection])

  const openDocsFor = useCallback(
    (group: DocGroup, target?: DocTarget): void => {
      if (!activeId) return
      const title = tabs.find((t) => t.tabId === activeId)?.title ?? 'Docs'
      window.claudeTerm.openDocsWindow(
        activeId,
        group,
        composeWindowTitle(title, activeStatus),
        target
      )
      // the docs window takes OS focus; leave the main window's focus on the
      // prompt/terminal so it's usable the moment you return
      restoreFocus(activeId)
    },
    [activeId, tabs, activeStatus, restoreFocus]
  )

  // /ct-add-file: the doc exists now — show it in the editor, ready to type in
  const editDoc = useCallback(
    (path: string): void => openDocsFor('docs', { path, edit: true }),
    [openDocsFor]
  )

  const attentionCount = tabs.filter((t) => needsInput(statuses[t.tabId])).length

  // Only this process's xterm knows what is on a tab's screen, so answer main's
  // request for one (a companion device asking what a session is doing).
  useEffect(() => {
    return window.claudeTerm.onScreenRequest((requestId, tabId) => {
      window.claudeTerm.screenReply(requestId, visibleScreen(tabId))
    })
  }, [])

  const paletteActions: PaletteAction[] = [
    { id: 'new-tab', label: 'New tab', shortcut: '⌘T', run: newTab },
    { id: 'open-folder', label: 'Open folder…', shortcut: '⌘O', run: () => void openFolder() },
    {
      id: 'next-attention',
      label: 'Jump to tab waiting for input',
      shortcut: '⇧⌘A',
      run: jumpAttention
    },
    { id: 'find', label: 'Find in terminal', shortcut: '⌘F', run: openSearch },
    {
      id: 'prompt-box',
      label: promptBox ? 'Type in the terminal (hide the prompt box)' : 'Use the prompt box',
      run: () => void window.claudeTerm.setAppSettings({ promptBox: !promptBox })
    },
    {
      id: 'new-window',
      label: 'New window',
      shortcut: '⌘N',
      run: () => window.claudeTerm.newWindow()
    },
    ...(activeId
      ? [
          {
            id: 'move-tab',
            label: 'Move tab to new window',
            shortcut: '⇧⌘N',
            run: () => void handOffTabs([activeId], { kind: 'new' })
          },
          {
            id: 'move-tab-main',
            label: 'Move tab to main window',
            shortcut: '⇧⌘M',
            run: () => window.claudeTerm.moveTabToMainWindow()
          }
        ]
      : []),
    {
      id: 'next-window',
      label: 'Next terminal window',
      shortcut: '⌃`',
      run: () => window.claudeTerm.nextWindow()
    },
    {
      id: 'mission',
      label: 'Mission control',
      shortcut: '⌘E',
      run: () => window.claudeTerm.openMission()
    },
    {
      id: 'board',
      label: 'Work board',
      shortcut: '⇧⌘E',
      run: () => window.claudeTerm.openBoard()
    },
    {
      id: 'connections',
      label: 'Connections — what goes through Claude’s sign-in',
      run: () => window.claudeTerm.openConnections()
    },
    { id: 'settings', label: 'Settings', shortcut: '⌘,', run: () => setShowSettings(true) },
    { id: 'activity', label: 'Activity hours', run: () => setShowActivity(true) },
    { id: 'companion', label: 'Phones — pair or revoke…', run: () => setShowCompanion(true) },
    { id: 'howto', label: 'Quick How-To', shortcut: '⌘/', run: () => setHelpSection('howto') },
    { id: 'guide', label: 'User Guide', run: () => setHelpSection('guide') },
    ...(activeId
      ? [{ id: 'restart-tab', label: 'Restart current tab', run: () => restartTab(activeId) }]
      : []),
    ...(showClaudeUi
      ? [
          { id: 'docs', label: 'Open files window', run: () => openDocsFor('docs' as DocGroup) },
          {
            id: 'diff',
            label: 'Review this turn’s changes',
            run: () => openDocsFor('diff')
          },
          { id: 'plan', label: 'Open files window on the plan', run: () => openDocsFor('plan') },
          {
            id: 'roadmap',
            label: 'Open files window on the roadmap',
            run: () => openDocsFor('roadmap')
          },
          {
            id: 'settings',
            label: 'Open files window on the settings',
            run: () => openDocsFor('settings')
          }
        ]
      : []),
    ...(updateVersion
      ? [
          {
            id: 'update',
            label: `Install update ${updateVersion}`,
            run: () => void window.claudeTerm.installUpdate()
          }
        ]
      : [])
  ]

  // Fill the active tab's prompt (only if empty) — used by the worklog panel to
  // tee up "Log my hours" after preparing a dispatch.
  const fillPromptIfEmpty = useCallback(
    (text: string): void => {
      if (!activeId) return
      if (promptBoxRef.current) promptRefs.current.get(activeId)?.fillIfEmpty(text)
      else if (terminalAtNormalInput(activeId)) getTerm(activeId)?.term.paste(text)
    },
    [activeId]
  )

  return (
    <div className="app">
      {dropTarget && (
        <div className="drop-overlay">
          {dropTarget === 'prompt' ? 'Drop to add file(s) to the prompt' : 'Drop to type path(s)'}
        </div>
      )}
      <TabBar
        tabs={tabs}
        activeId={activeId}
        statuses={statuses}
        colors={colors}
        onSelect={setActiveId}
        onClose={closeTab}
        onNewTab={newTab}
        onRename={renameTab}
        onReorder={reorderTabs}
        onMove={(tabId, target) => void handOffTabs([tabId], target)}
        onOpenActivity={() => setShowActivity(true)}
        updateVersion={updateVersion}
        onInstallUpdate={() => void window.claudeTerm.installUpdate()}
        attentionCount={attentionCount}
        onJumpAttention={jumpAttention}
      />
      <UpdateProgress onDone={() => activeIdRef.current && restoreFocus(activeIdRef.current)} />
      {showActivity && (
        <ActivityOverview
          onClose={() => {
            setShowActivity(false)
            if (activeId) restoreFocus(activeId)
          }}
          onFillPrompt={fillPromptIfEmpty}
        />
      )}
      {helpSection && (
        <HelpOverlay
          key={helpSection}
          section={helpSection}
          onClose={() => {
            setHelpSection(null)
            if (activeId) restoreFocus(activeId)
          }}
        />
      )}
      {showCompanion && <CompanionPanel onClose={() => setShowCompanion(false)} />}
      {showSettings && (
        <SettingsPanel
          onClose={() => {
            setShowSettings(false)
            if (activeId) restoreFocus(activeId)
          }}
        />
      )}

      {showPalette && (
        <CommandPalette
          tabs={tabs}
          statuses={statuses}
          activeId={activeId}
          actions={paletteActions}
          branches={recentBranches}
          onSelectTab={setActiveId}
          onWorktree={
            activeId && statuses[activeId]?.git
              ? (target) => void window.claudeTerm.openWorktree(activeId, target)
              : undefined
          }
          findSessions={window.claudeTerm.findSessions}
          onResume={(s) => void openTab(s.folders[0], undefined, s.sessionId)}
          onClose={() => {
            setShowPalette(false)
            if (activeId) restoreFocus(activeId)
          }}
        />
      )}
      {tabs.length === 0 ? (
        <div className="empty-state">
          <p>No terminals open.</p>
          <button onClick={newTab}>New terminal (⌘T)</button>
        </div>
      ) : (
        <>
          {tabs.map((tab) => (
            <TerminalPane
              key={tab.tabId}
              tabId={tab.tabId}
              active={tab.tabId === activeId}
              status={statuses[tab.tabId] ?? null}
              searchNonce={searchNonces[tab.tabId] ?? 0}
              onCloseSearch={() => closeSearch(tab.tabId)}
              onRestart={() => restartTab(tab.tabId)}
              onClose={() => closeTab(tab.tabId)}
            />
          ))}
          {showClaudeUi && activeStatus && (
            <StatusBar
              status={activeStatus}
              color={activeId ? colors[activeId] : undefined}
              onOpenDocs={openDocsFor}
            />
          )}
          {showClaudeUi && activeId && promptBox && (
            <PromptBox
              key={activeId}
              ref={(h) => {
                if (h) promptRefs.current.set(activeId, h)
              }}
              tabId={activeId}
              disabled={false}
              // focus on mount unless a dialog is waiting (that wants the terminal)
              autoFocus={focusForTab(focusStateOf(activeStatus)) === 'box'}
              focusState={focusStateOf(activeStatus)}
              onStepTab={stepTab}
              onColor={(color) => setTabColor(activeId, color)}
              color={colors[activeId]}
              onEditDoc={editDoc}
              onOpenPalette={openPalette}
              onFindInTerminal={openSearch}
              onShowHelp={() => setHelpSection('howto')}
            />
          )}
        </>
      )}
    </div>
  )
}
