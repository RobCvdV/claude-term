import type { SlashCommand, TabId } from '../../shared/types'
import { npmRunLine, scriptKey } from '../../shared/npm-script'
import { getSpellConfig, setSpellConfig, type SpellConfig, type SpellLang } from './spell'

// App-local commands: intercepted in the prompt box and handled inside the app,
// never sent to claude. They ride the same Monaco suggest widget as claude's
// real commands, but their name list and argument completions come from here.

export interface AppCompletion {
  label: string
  value: string
  detail?: string
  /** a directory: insert without a trailing space and reopen the popup to descend */
  isDir?: boolean
  /** accept replaces the WHOLE line with this text (Tab fills it, Enter runs it) */
  lineText?: string
}

export interface AppCommandCtx {
  tabId: TabId
  arg: string
  setColor: (color: string) => void
  setError: (msg: string) => void
  /** open one doc in the docs window's markdown editor */
  editDoc: (path: string) => void
}

export type ArgCompleter = (tabId: TabId, query: string) => Promise<AppCompletion[]>

/** Single-level directory picker: accepting a folder descends into it. */
const completeDir: ArgCompleter = async (tabId, query) => {
  const dirs = await window.claudeTerm.listDirs(tabId, query)
  return dirs.map((d) => ({ label: d, value: d, isDir: true }))
}

/** completeDir, with the tab's added folders offered as starting points too. */
const completeWorkspaceDir: ArgCompleter = async (tabId, query) => {
  const [local, extras] = await Promise.all([
    completeDir(tabId, query),
    query.includes('/') ? [] : window.claudeTerm.extraDirs(tabId)
  ])
  const q = query.trim().toLowerCase()
  const roots = extras
    .filter((f) => f.name.toLowerCase().includes(q))
    .map((f) => ({ label: `${f.name}/`, value: `${f.path}/`, detail: f.path, isDir: true }))
  return [...local, ...roots]
}

export interface AppCommand {
  name: string
  description: string
  hint?: string
  /** Enter on an argument suggestion accepts it AND submits (runs) immediately. */
  runOnPick?: boolean
  /** reject a submitted arg so the command falls through to claude instead. */
  validate?: (arg: string) => boolean
  /** argument suggestions for the current query (drives the `/name <arg>` popup). */
  complete?: (tabId: TabId, query: string) => Promise<AppCompletion[]>
  /** run on submit; return false to KEEP the box text (e.g. on error), else clear. */
  run: (ctx: AppCommandCtx) => boolean | Promise<boolean>
}

/** All /ct-…, so none is hidden behind a Claude Code command of the same name. */
export const APP_COMMANDS: AppCommand[] = [
  {
    name: 'ct-update',
    description: 'Update claude-term to its newest release: it restarts, your tabs reopen',
    run: () => {
      void window.claudeTerm.installUpdate()
      return true
    }
  },
  {
    name: 'ct-edit',
    description: 'Open any file in the file window (a .log opens in Loggy; --editor keeps it here)',
    hint: '[--editor] <file[:line]>',
    validate: (arg) => arg.trim().length > 0,
    complete: async (tabId, query) => {
      const files = await window.claudeTerm.searchFiles(tabId, query)
      return files.map((f) => ({ label: f, value: f, isDir: f.endsWith('/') }))
    },
    run: async ({ tabId, arg, setError }) => {
      const res = await window.claudeTerm.editFile(tabId, arg)
      // a failure keeps the line to fix; a warning still opened the file
      if (!res.ok || res.warning) setError(res.text)
      return res.ok
    }
  },
  {
    name: 'ct-add-file',
    description: 'Create a file (any text format) and open it in the docs editor',
    hint: '<folder/name>',
    complete: completeWorkspaceDir,
    run: async ({ tabId, arg, setError, editDoc }) => {
      const res = await window.claudeTerm.createDoc(tabId, arg)
      // null = the "create the folder too?" question was declined; leave the
      // line in the box so the path can be corrected rather than retyped
      if (!res) return false
      if (!res.ok) {
        setError(res.error)
        return false
      }
      editDoc(res.path)
      return true
    }
  },
  {
    name: 'ct-remove-dir',
    description: 'Drop an extra folder from this tab (Claude keeps it until restart)',
    hint: '<folder>',
    runOnPick: true,
    validate: (arg) => arg.trim().length > 0,
    complete: async (tabId, query) => {
      const dirs = await window.claudeTerm.extraDirs(tabId)
      const q = query.trim().toLowerCase()
      return dirs
        .filter((d) => !q || d.name.toLowerCase().includes(q) || d.path.toLowerCase().includes(q))
        .map((d) => ({ label: d.name, value: d.path, detail: d.path }))
    },
    run: async ({ tabId, arg, setError }) => {
      const res = await window.claudeTerm.removeDir(tabId, arg)
      if (!res.ok) {
        setError(res.error)
        return false
      }
      return true
    }
  },
  {
    name: 'ct-color',
    description:
      'Tint this tab, or its project everywhere (a color name, #rrggbb, "off" or "reset")',
    hint: '<color>',
    validate: (arg) => /^\S+$/.test(arg),
    run: ({ arg, setColor }) => {
      setColor(arg.toLowerCase())
      return true
    }
  },
  {
    name: 'ct-switch',
    description: 'Switch git branch, here or in an added repo (repo:branch)',
    hint: '<[repo:]branch>',
    runOnPick: true,
    validate: (arg) => arg.trim().length > 0,
    complete: async (tabId, query) => {
      const choices = await window.claudeTerm.listBranches(tabId, query)
      return choices.map((c) => ({ label: c.key, value: c.key, detail: c.repo && c.root }))
    },
    run: async ({ tabId, arg, setError }) => {
      const res = await window.claudeTerm.switchBranch(tabId, arg)
      if (!res.ok) {
        setError(res.error || 'git switch failed')
        return false
      }
      const where = res.repo ? `the added repo \`${res.repo}\`` : 'this repo'
      // notify only (no /clear): let claude know its file view may be stale
      window.claudeTerm.submitPrompt(
        tabId,
        `FYI: I switched ${where} to branch \`${res.branch ?? arg}\`. Files you read earlier may have changed — re-read before editing.`,
        0
      )
      return true
    }
  },
  {
    name: 'ct-npm',
    description: 'Run an npm script (one folder deep, added folders as repo:script)',
    hint: '<[repo:]script>',
    runOnPick: true,
    validate: (arg) => arg.trim().length > 0,
    complete: async (tabId, query) => {
      const scripts = await window.claudeTerm.listNpmScripts(tabId, query)
      return scripts.map((s) => {
        const key = scriptKey(s)
        return { label: key, value: key, detail: s.command, lineText: npmRunLine(s) }
      })
    },
    run: async ({ tabId, arg }) => {
      // hand-typed arg: first token may be a "[repo:][dir/]script" key; the rest is params
      const [head, ...params] = arg.trim().split(/\s+/)
      const scripts = await window.claudeTerm.listNpmScripts(tabId, head)
      const hit = scripts.find((s) => scriptKey(s) === head)
      const base = hit ? npmRunLine(hit).trimEnd() : `!npm run ${head}`
      window.claudeTerm.submitPrompt(tabId, [base, ...params].join(' '), 0)
      return true
    }
  },
  {
    name: 'ct-spell',
    description: 'Text checking: spelling languages, or grammar in the docs editor',
    hint: '<off|en|nl|en+nl|grammar>',
    runOnPick: true,
    validate: (arg) => !!parseSpellArg(arg),
    complete: async () => {
      const active = isActiveSpellChoice(getSpellConfig())
      return SPELL_CHOICES.map((c) => ({
        label: c.label,
        value: c.value,
        detail: active(c.value) ? `${c.detail} (current)` : c.detail
      }))
    },
    run: ({ arg }) => {
      const parsed = parseSpellArg(arg)
      if (parsed) setSpellConfig(parsed)
      return true
    }
  }
]

const SPELL_CHOICES = [
  { label: 'en+nl', value: 'en+nl', detail: 'Spelling: English and Dutch' },
  { label: 'en', value: 'en', detail: 'Spelling: English only' },
  { label: 'nl', value: 'nl', detail: 'Spelling: Dutch only' },
  { label: 'grammar on', value: 'grammar', detail: 'Grammar in the docs editor' },
  { label: 'grammar off', value: 'nogrammar', detail: 'No grammar checking' },
  { label: 'off', value: 'off', detail: 'No spelling, no grammar' }
]

/** Which menu entry matches the live config, so it can be marked "(current)". */
function isActiveSpellChoice(c: SpellConfig): (value: string) => boolean {
  return (value) => {
    if (value === 'off') return !c.enabled
    if (value === 'grammar') return c.enabled && c.grammar
    if (value === 'nogrammar') return !c.grammar
    return c.enabled && c.langs.join('+') === value
  }
}

/**
 * `off` / `on`, `grammar` / `nogrammar`, or a `+`-joined language list. Anything
 * unrecognised returns null, which sends the line to claude instead.
 */
function parseSpellArg(arg: string): SpellConfig | null {
  const value = arg.trim().toLowerCase()
  const current = getSpellConfig()
  if (value === 'off') return { ...current, enabled: false }
  if (value === 'on' || value === '') return { ...current, enabled: true }
  if (value === 'grammar') return { ...current, enabled: true, grammar: true }
  if (value === 'nogrammar') return { ...current, grammar: false }
  const langs = value.split(/[+,\s]+/)
  if (!langs.every((l): l is SpellLang => l === 'en' || l === 'nl')) return null
  return { ...current, enabled: true, langs: [...new Set(langs)] }
}

const byName = new Map(APP_COMMANDS.map((c) => [c.name, c]))

export function getAppCommand(name: string): AppCommand | undefined {
  return byName.get(name)
}

// claude's own commands we don't intercept but DO assist with a directory
// picker for their path argument; the full "/name <path>" still goes to claude.
const PATH_COMMANDS = new Set(['add-dir'])

/**
 * Argument completer for `/name <arg>`, if any — an app command's own
 * `complete`, or the directory picker for a path command (/add-dir).
 * Independent of whether the command is intercepted.
 */
export function getArgCompleter(name: string): ArgCompleter | undefined {
  const cmd = getAppCommand(name)
  if (cmd?.complete) return cmd.complete
  if (PATH_COMMANDS.has(name)) return completeDir
  return undefined
}

/** Does Enter on this line's arg suggestion mean "pick + run immediately"? */
export function picksAndRuns(line: string): boolean {
  const m = /^\/(\S+)(?:\s|$)/.exec(line.trim())
  if (!m) return false
  // intercepted app commands (e.g. /ct-switch) run on Enter; dir picks descend
  return !!getAppCommand(m[1])?.runOnPick
}

/** App commands mapped to the SlashCommand shape, for the `/` command menu. */
export function appSlashCommands(): SlashCommand[] {
  return APP_COMMANDS.map((c) => ({
    name: c.name,
    description: c.description,
    hint: c.hint ?? '',
    source: 'app'
  }))
}

/** Match a fully-typed message to an app command + its (validated) argument. */
export function matchAppCommand(text: string): { cmd: AppCommand; arg: string } | null {
  const line = text.split('\n')[0].trim()
  const m = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(line)
  if (!m) return null
  const cmd = getAppCommand(m[1])
  if (!cmd) return null
  const arg = (m[2] ?? '').trim()
  if (cmd.validate && !cmd.validate(arg)) return null
  return { cmd, arg }
}
