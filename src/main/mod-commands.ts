import { relative } from 'path'
import type { CreateDocResult, NpmScript, StartTicketResult, TabId } from '../shared/types'
import { npmRunLine, scriptKey } from '../shared/npm-script'
import { describeUntil, parseAwakeUntil } from '../shared/awake'

/**
 * claude-term's own commands, all /ct-…, so none is hidden behind a Claude Code
 * command of the same name: for a tab typing straight into Claude Code, the
 * term-bridge mod registers them as slash commands and asks here to run or
 * complete one.
 */

/** What the mod does with a run: print `text` and leave `context` for the model. */
export interface ModCommandResult {
  text: string
  context?: string
}

export interface ModSuggestion {
  /** what taking it writes over the word being typed */
  text: string
  label?: string
  description?: string
}

export interface ModCommandDeps {
  /** the tab's folder, for showing paths short */
  cwd(tabId: TabId): string | null
  /** type into Claude Code's input once the command is done (a leading `!` is shell mode) */
  type(tabId: TabId, text: string): void
  /** send a prompt to the session once the command is done */
  submit(tabId: TabId, text: string): void
  setColor(tabId: TabId, color: string): void
  /** tickets to pick up, the likeliest first */
  tickets(tabId: TabId): Promise<{ key: string; summary: string; status: string }[]>
  pickup(tabId: TabId, key: string): Promise<StartTicketResult>
  /** open a new tab in a worktree of this tab's repo; what happened */
  worktree(tabId: TabId, target: string, prompt: string): Promise<{ ok: boolean; text: string }>
  /** this tab's own repo's branches matching `query` */
  branchNames(tabId: TabId, query: string): Promise<string[]>
  createFile(tabId: TabId, path: string): Promise<CreateDocResult | null>
  openInEditor(tabId: TabId, path: string): void
  switchBranch(
    tabId: TabId,
    arg: string
  ): Promise<{ ok: boolean; error?: string; branch?: string; repo?: string }>
  removeDir(tabId: TabId, arg: string): { ok: true; dir: string } | { ok: false; error: string }
  npmScripts(tabId: TabId, query: string): Promise<NpmScript[]>
  branches(tabId: TabId, query: string): Promise<{ key: string; root?: string; repo?: string }[]>
  dirs(tabId: TabId, query: string): Promise<string[]>
  extraDirs(tabId: TabId): { name: string; path: string }[]
  /** have Claudia look into something; how many devices heard it */
  askClaudia(tabId: TabId, ask: 'status' | 'waiting' | 'board'): number
  /** have Claudia keep quiet until told otherwise, or talk again; how many heard it */
  quietClaudia(quiet: boolean): number
  /** start Claudia, or send her away; what happened */
  summonClaudia(away: boolean): Promise<string>
  /** install the newest claude-term, restarting it; what happens */
  update(): Promise<string>
  /** until when the Mac is kept awake; null when it isn't */
  awakeUntil(): number | null
  setAwakeUntil(until: number | null): void
  /** open a file in the file window (a .log in Loggy); what happened */
  editFile(tabId: TabId, arg: string): Promise<{ ok: boolean; text: string }>
  /** project files matching what's typed, `~` and `/` navigable */
  files(tabId: TabId, query: string): Promise<string[]>
}

export const MOD_COMMANDS = [
  {
    name: 'ct-color',
    description:
      'Tint this tab, or its project everywhere (a color name, #rrggbb, "off" or "reset")',
    hint: '<color>'
  },
  {
    name: 'ct-edit',
    description: 'Open any file in the file window (a .log opens in Loggy; --editor keeps it here)',
    hint: '[--editor] <file[:line]>'
  },
  {
    name: 'ct-add-file',
    description: 'Create a file and open it in the file window',
    hint: '<folder/name>'
  },
  {
    name: 'ct-switch',
    description: 'Switch git branch, here or in an added repo (repo:branch)',
    hint: '<[repo:]branch>'
  },
  {
    name: 'ct-npm',
    description: 'Run an npm script (one folder deep, added folders as repo:script)',
    hint: '<[repo:]script>'
  },
  {
    name: 'ct-remove-dir',
    description: 'Take an added folder back out of this tab',
    hint: '<folder>'
  },
  {
    name: 'ct-claudia-status',
    description: 'Claudia: what this session is about and where it is at',
    hint: ''
  },
  {
    name: 'ct-claudia-waiting',
    description: 'Claudia: which sessions are waiting for you, one card each',
    hint: ''
  },
  {
    name: 'ct-claudia-board',
    description: 'Claudia: what on the Work board needs you, one card each',
    hint: ''
  },
  {
    name: 'ct-quiet',
    description: 'Claudia: say nothing until you let her talk again (/ct-quiet-no-more)',
    hint: ''
  },
  {
    name: 'ct-quiet-no-more',
    description: 'Claudia: she may talk again',
    hint: ''
  },
  {
    name: 'ct-summon-claudia',
    description: 'Claudia: start her ("away" sends her off)',
    hint: '[away]'
  },
  {
    name: 'ct-update',
    description: 'Update claude-term to its newest release: it restarts, your tabs reopen',
    hint: ''
  },
  {
    name: 'ct-awake',
    description: 'Keep the Mac awake until a time (19:00, 2h), "off" lets it sleep',
    hint: '<19:00|2h|off>'
  },
  {
    name: 'ct-pickup',
    description: 'Start on a Jira ticket: its branch, assigned to you in Active, and a first look',
    hint: '<ticket>'
  },
  {
    name: 'ct-worktree',
    description: 'New tab with a session in a fresh worktree of this repo, on a branch or ticket',
    hint: '<branch|ticket> [first prompt]'
  }
] as const

const TICKET_RE = /^[A-Z][A-Z0-9]+-\d+$/
/** a typeahead, not a search page */
const MAX_TICKETS = 30

const COLORS = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink', 'off']

/** The next three whole hours at least 15 minutes away, a few spans, and off. */
function awakeChoices(now: Date): ModSuggestion[] {
  const first = now.getMinutes() >= 45 ? 2 : 1
  const hours = [0, 1, 2].map(
    (n) => `${String((now.getHours() + first + n) % 24).padStart(2, '0')}:00`
  )
  return [
    ...hours.map((text) => ({ text })),
    ...['1h', '2h', '4h'].map((text) => ({ text, description: 'from now' })),
    { text: 'off', description: 'let the Mac sleep now' }
  ]
}

export async function runModCommand(
  deps: ModCommandDeps,
  tabId: TabId,
  name: string,
  args: string
): Promise<ModCommandResult> {
  const arg = args.trim()
  switch (name) {
    case 'ct-color': {
      if (!/^\S+$/.test(arg)) return { text: 'Usage: /ct-color <name|#rrggbb|off|reset>' }
      deps.setColor(tabId, arg.toLowerCase())
      return { text: `Tab color: ${arg.toLowerCase()}` }
    }
    case 'ct-add-file': {
      if (!arg) return { text: 'Usage: /ct-add-file <folder/name>' }
      const res = await deps.createFile(tabId, arg)
      if (!res) return { text: 'Not created.' }
      if (!res.ok) return { text: res.error }
      deps.openInEditor(tabId, res.path)
      const cwd = deps.cwd(tabId)
      return { text: `Created ${cwd ? relative(cwd, res.path) : res.path}` }
    }
    case 'ct-edit':
      return { text: (await deps.editFile(tabId, arg)).text }
    case 'ct-switch': {
      if (!arg) return { text: 'Usage: /ct-switch <[repo:]branch>' }
      const res = await deps.switchBranch(tabId, arg)
      if (!res.ok) return { text: res.error || 'git switch failed' }
      const branch = res.branch ?? arg
      const where = res.repo ? `the added repo \`${res.repo}\`` : 'this repo'
      return {
        text: `Switched ${res.repo ? `${res.repo} ` : ''}to ${branch}`,
        context: `I switched ${where} to branch \`${branch}\`. Files you read earlier may have changed — re-read before editing.`
      }
    }
    case 'ct-npm': {
      if (!arg) return { text: 'Usage: /ct-npm <[repo:]script> [params]' }
      const [head, ...params] = arg.split(/\s+/)
      const hit = (await deps.npmScripts(tabId, head)).find((s) => scriptKey(s) === head)
      const base = hit ? npmRunLine(hit).trimEnd() : `!npm run ${head}`
      deps.type(tabId, [base, ...params].join(' ') + ' ')
      return { text: '' }
    }
    case 'ct-pickup': {
      const key = arg.split(/\s+/)[0]?.toUpperCase() ?? ''
      if (!TICKET_RE.test(key)) return { text: 'Usage: /ct-pickup <ticket, e.g. MTX-123>' }
      const res = await deps.pickup(tabId, key)
      if (!res.ok) return { text: res.error }
      deps.submit(tabId, res.prompt)
      const jira = res.warnings.length ? ` — but Jira: ${res.warnings.join('; ')}` : ''
      return { text: `${res.created ? 'Created' : 'On'} ${res.branch}${jira}` }
    }
    case 'ct-worktree': {
      const m = /^(\S+)\s*([\s\S]*)$/.exec(arg)
      if (!m) return { text: 'Usage: /ct-worktree <branch|ticket> [first prompt]' }
      return { text: (await deps.worktree(tabId, m[1], m[2])).text }
    }
    case 'ct-claudia-status':
    case 'ct-claudia-waiting':
    case 'ct-claudia-board': {
      const ask =
        name === 'ct-claudia-status' ? 'status' : name === 'ct-claudia-board' ? 'board' : 'waiting'
      const heard = deps.askClaudia(tabId, ask)
      return { text: heard ? 'Asked Claudia.' : "Claudia isn't connected." }
    }
    case 'ct-quiet':
    case 'ct-quiet-no-more': {
      const quiet = name === 'ct-quiet'
      if (!deps.quietClaudia(quiet)) return { text: "Claudia isn't connected." }
      return {
        text: quiet ? 'Claudia keeps quiet until /ct-quiet-no-more.' : 'Claudia may talk again.'
      }
    }
    case 'ct-summon-claudia': {
      if (arg && arg !== 'away') return { text: 'Usage: /ct-summon-claudia [away]' }
      return { text: await deps.summonClaudia(arg === 'away') }
    }
    case 'ct-update':
      return { text: await deps.update() }
    case 'ct-awake': {
      if (arg.toLowerCase() === 'off') {
        deps.setAwakeUntil(null)
        return { text: 'The Mac may sleep again.' }
      }
      const until = arg ? parseAwakeUntil(arg) : deps.awakeUntil()
      if (arg && !until) return { text: 'Usage: /ct-awake <19:00 | 2h | 90m | off>' }
      if (!until) return { text: 'Not keeping the Mac awake. /ct-awake 19:00 or 2h sets a time.' }
      if (arg) deps.setAwakeUntil(until)
      return { text: `Keeping the Mac awake until ${describeUntil(until)}.` }
    }
    case 'ct-remove-dir': {
      if (!arg) return { text: 'Usage: /ct-remove-dir <folder>' }
      const res = deps.removeDir(tabId, arg)
      return { text: res.ok ? `Removed ${res.dir} from this tab` : res.error }
    }
    default:
      return { text: `Unknown command /${name}` }
  }
}

export async function completeModCommand(
  deps: ModCommandDeps,
  tabId: TabId,
  name: string,
  query: string
): Promise<ModSuggestion[]> {
  const q = query.toLowerCase()
  switch (name) {
    case 'ct-color':
      return COLORS.filter((c) => c.startsWith(q)).map((text) => ({ text }))
    case 'ct-awake':
      return awakeChoices(new Date()).filter((c) => c.text.startsWith(q))
    case 'ct-add-file': {
      const local = (await deps.dirs(tabId, query)).map((d) => ({ text: d }))
      if (query.includes('/')) return local
      const roots = deps
        .extraDirs(tabId)
        .filter((f) => f.name.toLowerCase().includes(q))
        .map((f) => ({ text: `${f.path}/`, label: `${f.name}/`, description: f.path }))
      return [...local, ...roots]
    }
    case 'ct-edit':
      return (await deps.files(tabId, query)).map((text) => ({ text }))
    case 'ct-switch':
      return (await deps.branches(tabId, query)).map((b) => ({
        text: b.key,
        ...(b.repo ? { description: b.root } : {})
      }))
    case 'ct-npm':
      return (await deps.npmScripts(tabId, query)).map((s) => ({
        text: scriptKey(s),
        description: s.command
      }))
    case 'ct-pickup':
      return (await deps.tickets(tabId))
        .filter((t) => t.key.toLowerCase().includes(q) || t.summary.toLowerCase().includes(q))
        .slice(0, MAX_TICKETS)
        .map((t) => ({ text: t.key, description: `${t.summary} · ${t.status}` }))
    case 'ct-worktree': {
      const [tickets, branches] = await Promise.all([
        deps.tickets(tabId),
        deps.branchNames(tabId, query)
      ])
      return [
        ...tickets
          .filter((t) => t.key.toLowerCase().includes(q) || t.summary.toLowerCase().includes(q))
          .slice(0, MAX_TICKETS)
          .map((t) => ({ text: t.key, description: `${t.summary} · ${t.status}` })),
        ...branches.map((text) => ({ text }))
      ]
    }
    case 'ct-remove-dir':
      return deps
        .extraDirs(tabId)
        .filter((f) => f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q))
        .map((f) => ({ text: f.path, label: f.name, description: f.path }))
    default:
      return []
  }
}
