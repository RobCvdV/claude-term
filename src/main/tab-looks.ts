import { homedir } from 'os'
import { basename } from 'path'
import {
  freeWorkNumber,
  NO_COLOR,
  PROJECT_COLORS,
  projectColor,
  randomWorkColor,
  type TabLook
} from '../shared/project-colors'
import type { TabId } from '../shared/types'
import { mainCheckout } from './project-dirs'
import { readProjectSettings, writeProjectSettings } from './project-settings'
import { remoteOf } from './work-start'

const OFF = ['off', 'none', 'clear']
const RESET = ['reset', 'default']

/** The repo `cwd` belongs to, the same for each of its checkouts and worktrees; null outside git. */
export async function repoOf(cwd: string): Promise<string | null> {
  const root = mainCheckout(cwd)
  if (!root) return null
  const remote = await remoteOf(cwd).catch(() => null)
  return remote?.repo ?? basename(root).replace(/-\d+$/, '')
}

export interface TabLooksDeps {
  /** the tab's folder; null once it is closed */
  cwdOf: (tabId: TabId) => string | null
  repoOf: (cwd: string) => Promise<string | null>
  /** `projectColors` from the app's settings */
  overrides: () => Record<string, string>
  setOverrides: (map: Record<string, string>) => void
  random?: () => number
}

interface WorkTab {
  n: number
  color: string | null
}

/** What each tab looks like: its project's colour, or a "Work N" of its own. */
export class TabLooks {
  private readonly work = new Map<TabId, WorkTab>()

  constructor(private readonly deps: TabLooksDeps) {}

  /** A saved tab comes back with the number and colour it had. */
  restore(tabId: TabId, saved: { n: number; color?: string }): void {
    const taken = [...this.work.values()].map((w) => w.n)
    this.work.set(tabId, {
      n: taken.includes(saved.n) ? freeWorkNumber(taken) : saved.n,
      color: saved.color ?? null
    })
  }

  forget(tabId: TabId): void {
    this.work.delete(tabId)
  }

  async look(tabId: TabId): Promise<TabLook> {
    const at = await this.place(tabId)
    if (!at) return { color: null, work: null }
    if (at.project !== undefined) {
      this.work.delete(tabId)
      return { color: at.project, work: null }
    }
    const tab = this.work.get(tabId) ?? this.add(tabId)
    return { color: folderColor(at.cwd) ?? tab.color, work: tab.n }
  }

  /** `/ct-color`: for a project all its tabs, else this tab and its folder. */
  async setColor(tabId: TabId, color: string): Promise<TabLook> {
    const at = await this.place(tabId)
    if (!at) return { color: null, work: null }
    const off = OFF.includes(color)
    const reset = RESET.includes(color)
    if (at.repo && at.project !== undefined) {
      const map = { ...this.deps.overrides() }
      if (reset) delete map[at.repo]
      else map[at.repo] = off ? NO_COLOR : color
      this.deps.setOverrides(map)
    } else {
      const tab = this.work.get(tabId) ?? this.add(tabId)
      tab.color = off ? null : reset ? this.freshColor() : color
      if (at.cwd !== homedir()) {
        writeProjectSettings(at.cwd, { tabColor: off || reset ? null : color })
      }
    }
    return this.look(tabId)
  }

  private async place(
    tabId: TabId
  ): Promise<{ cwd: string; repo: string | null; project: string | null | undefined } | null> {
    for (;;) {
      const cwd = this.deps.cwdOf(tabId)
      if (!cwd) return null
      const repo = await this.deps.repoOf(cwd)
      // closed or moved to another folder meanwhile
      if (this.deps.cwdOf(tabId) !== cwd) continue
      return { cwd, repo, project: repo ? projectColor(repo, this.deps.overrides()) : undefined }
    }
  }

  private add(tabId: TabId): WorkTab {
    const tab = {
      n: freeWorkNumber([...this.work.values()].map((w) => w.n)),
      color: this.freshColor()
    }
    this.work.set(tabId, tab)
    return tab
  }

  private freshColor(): string {
    const taken = [
      ...Object.values({ ...PROJECT_COLORS, ...this.deps.overrides() }),
      ...[...this.work.values()].flatMap((w) => w.color ?? [])
    ]
    return randomWorkColor(taken, this.deps.random)
  }
}

/** The colour chosen for a folder that is no project; the home folder is where any work starts. */
const folderColor = (cwd: string): string | undefined =>
  cwd === homedir() ? undefined : readProjectSettings(cwd).tabColor
