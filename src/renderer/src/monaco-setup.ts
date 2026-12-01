// Import the editor API namespace + all editor *features* (suggest widget,
// word operations, bracket matching, clipboard, …) but NONE of Monaco's ~90
// bundled languages or its TS/JSON/CSS/HTML language services — we only ever
// register our own empty `claude-prompt` language, so those are dead weight.
// (The full `monaco-editor` entry = editor.all + all of that.)
import * as monaco from 'monaco-editor/editor/editor.api'
import 'monaco-editor/features/register.all.js'
// The languages we opt into, each self-registering on import. Markdown is for
// the docs editor; the rest cover config files and the common source types the
// file window opens (see config-lang.ts for the file → language mapping). These are tokenizers
// only — no language service, no extra worker.
import 'monaco-editor/languages/definitions/markdown/register.js'
import 'monaco-editor/languages/definitions/yaml/register.js'
import 'monaco-editor/languages/definitions/xml/register.js'
import 'monaco-editor/languages/definitions/ini/register.js'
import 'monaco-editor/languages/definitions/shell/register.js'
import 'monaco-editor/languages/definitions/dockerfile/register.js'
import 'monaco-editor/languages/definitions/ruby/register.js'
import 'monaco-editor/languages/definitions/java/register.js'
import 'monaco-editor/languages/definitions/pascal/register.js'
import 'monaco-editor/languages/definitions/typescript/register.js'
import 'monaco-editor/languages/definitions/javascript/register.js'
import 'monaco-editor/languages/definitions/html/register.js'
import 'monaco-editor/languages/definitions/css/register.js'
import 'monaco-editor/languages/definitions/scss/register.js'
import 'monaco-editor/languages/definitions/less/register.js'
import 'monaco-editor/languages/definitions/python/register.js'
import 'monaco-editor/languages/definitions/sql/register.js'
import 'monaco-editor/languages/definitions/csharp/register.js'
import 'monaco-editor/languages/definitions/kotlin/register.js'
import 'monaco-editor/languages/definitions/swift/register.js'
import 'monaco-editor/languages/definitions/go/register.js'
import 'monaco-editor/languages/definitions/bat/register.js'
import 'monaco-editor/languages/definitions/powershell/register.js'
// JSON is the exception: it gets the full language service (its own worker), so
// a trailing comma or duplicate key in a settings file is flagged before saving
// rather than silently breaking whatever reads it.
import 'monaco-editor/language/json/monaco.contribution'
import editorWorker from 'monaco-editor/editor/editor.worker?worker'
import jsonWorker from 'monaco-editor/language/json/json.worker?worker'
import { StandaloneServices } from 'monaco-editor/editor/standalone/browser/standaloneServices'
import type { TabId } from '../../shared/types'
import { appSlashCommands, getArgCompleter } from './app-commands'
import { filterFor } from './completion-filter'
import { MARKDOWN_LANG } from './config-lang'
import { registerSpellActions } from './spell'
import { registerGrammarActions } from './grammar'
import { MONACO_SCROLLBAR_THEME } from './scrollbar'

self.MonacoEnvironment = {
  getWorker: (_id, label) => (label === 'json' ? new jsonWorker() : new editorWorker())
}

export const PROMPT_LANG = 'claude-prompt'
// the language ids live in config-lang, which stays monaco-free; re-exported
// here because this is where the rest of the app has always imported them from
export { MARKDOWN_LANG }

/** The json language service's config. Monaco registers it on the `monaco`
 *  namespace at runtime, but its ESM type declaration is empty (`export {}`),
 *  so this is the shape we need, declared locally. */
interface JsonDefaults {
  setDiagnosticsOptions(options: {
    validate?: boolean
    allowComments?: boolean
    enableSchemaRequest?: boolean
    schemas?: unknown[]
  }): void
}

const noEvent = (): monaco.IDisposable => ({ dispose: () => {} })
const viewport = (): { width: number; height: number } => ({
  width: document.body.clientWidth,
  height: document.body.clientHeight
})

/**
 * Monaco's standalone layout service answers "how big is the window?" with the
 * focused editor's own container. Popups that size themselves against it then
 * get squeezed into the 64px prompt box — the quick-fix list caps its height at
 * 70% of it, so it renders as one scrolling row. Both our editors live in a
 * normal window, so measure against the document instead.
 */
const windowLayoutService = {
  _serviceBrand: undefined,
  onDidLayoutMainContainer: noEvent,
  onDidLayoutActiveContainer: noEvent,
  onDidLayoutContainer: noEvent,
  onDidChangeActiveContainer: noEvent,
  onDidAddContainer: noEvent,
  mainContainerOffset: { top: 0, quickPickTop: 0 },
  activeContainerOffset: { top: 0, quickPickTop: 0 },
  get mainContainer() {
    return document.body
  },
  get activeContainer() {
    return document.body
  },
  get mainContainerDimension() {
    return viewport()
  },
  get activeContainerDimension() {
    return viewport()
  },
  get containers() {
    return [document.body]
  },
  getContainer: () => document.body,
  whenContainerStylesLoaded: () => undefined,
  focus: () => {
    monaco.editor
      .getEditors()
      .find((e) => e.hasTextFocus())
      ?.focus()
  }
}

let initialized = false

export function setupMonaco(): typeof monaco {
  if (initialized) return monaco
  initialized = true

  // Must come before ANY other Monaco call: the first call into the standalone
  // services locks the collection in (they all fall back to `initialize({})`),
  // and overrides supplied later are silently dropped.
  StandaloneServices.initialize({ layoutService: windowLayoutService })
  // exposed for scripted E2E testing (CDP)
  ;(window as unknown as Record<string, unknown>).__monaco = monaco

  monaco.languages.register({ id: PROMPT_LANG })
  // words may contain path characters so @dir/file keeps filtering as one token
  monaco.languages.setLanguageConfiguration(PROMPT_LANG, {
    wordPattern: /[^\s]+/
  })

  monaco.editor.defineTheme('claude-term', {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#2a2b30',
      'editor.foreground': '#d4d4d8',
      'editorCursor.foreground': '#d4d4d8',
      'editorSuggestWidget.background': '#232428',
      'editorSuggestWidget.border': '#35363c',
      'editorSuggestWidget.selectedBackground': '#3b3f46',
      'editorSuggestWidget.highlightForeground': '#d97757',
      'editor.lineHighlightBackground': '#2a2b30',
      'editorWidget.background': '#232428',
      'editorWidget.border': '#35363c',
      ...MONACO_SCROLLBAR_THEME,
      // spelling is the only thing that raises Info markers here — keep the
      // squiggle muted so a typo never reads as an error
      'editorInfo.foreground': '#8a8f99',
      'editorOverviewRuler.infoForeground': '#8a8f9944'
    }
  })

  // Comments are tolerated (tsconfig.json, .vscode/*.json and Claude's own
  // settings files use them), and schema fetching is off: the renderer runs
  // from file:// under a `connect-src 'self'` CSP, so a request would only fail.
  const json = (monaco.languages as unknown as { json?: { jsonDefaults: JsonDefaults } }).json
  json?.jsonDefaults.setDiagnosticsOptions({
    validate: true,
    allowComments: true,
    enableSchemaRequest: false,
    schemas: []
  })

  registerSpellActions([PROMPT_LANG, MARKDOWN_LANG])
  // grammar only ever runs in the docs (markdown) editor
  registerGrammarActions([MARKDOWN_LANG])

  monaco.languages.registerCompletionItemProvider(PROMPT_LANG, {
    triggerCharacters: ['/', '@'],
    provideCompletionItems: async (model, position) => {
      const tabId = tabIdFromModel(model)
      if (!tabId) return { suggestions: [] }
      const line = model.getLineContent(position.lineNumber)
      const before = line.slice(0, position.column - 1)

      // command arguments: "/ct-switch <query>" or "/add-dir <path>" → the
      // command's own picker (git branches, directories). Only the arg span is
      // replaced, so insertText is the bare value; incomplete:true re-queries
      // every keystroke so the backend's filtering wins over monaco's local one.
      // No completer → fall through (so "@file" after a slash still works).
      if (position.lineNumber === 1 && before.startsWith('/')) {
        const argMatch = /^\/(\S+)\s+([\s\S]*)$/.exec(before)
        const completer = argMatch ? getArgCompleter(argMatch[1]) : undefined
        if (argMatch && completer) {
          const query = argMatch[2]
          const items = await completer(tabId, query)
          const argStart = position.column - query.length
          const argRange = new monaco.Range(1, argStart, 1, position.column)
          // lineText items (e.g. /ct-npm) swap the whole line for a runnable command
          const lineRange = new monaco.Range(1, 1, 1, position.column)
          return {
            suggestions: items.map((it, i) => ({
              label: it.label,
              kind: it.isDir
                ? monaco.languages.CompletionItemKind.Folder
                : monaco.languages.CompletionItemKind.Value,
              detail: it.detail,
              insertText: it.lineText ?? it.value,
              filterText: it.lineText
                ? filterFor(`/${argMatch[1]} ${query}`, `/${argMatch[1]} ${it.value}`)
                : filterFor(query, it.value),
              sortText: String(i).padStart(4, '0'),
              range: it.lineText ? lineRange : argRange,
              // dirs: reopen the popup on accept so the user descends a level
              command: it.isDir
                ? { id: 'editor.action.triggerSuggest', title: 'descend' }
                : undefined
            })),
            incomplete: true
          }
        }
      }

      // slash commands: only as the very first token of the message
      if (position.lineNumber === 1 && before.startsWith('/') && !/\s/.test(before)) {
        // app-local commands first, then claude's own commands/skills
        const commands = [...appSlashCommands(), ...(await window.claudeTerm.listCommands(tabId))]
        const range = new monaco.Range(1, 1, 1, position.column)
        return {
          suggestions: commands.map((cmd) => {
            const hasArgs = !!getArgCompleter(cmd.name)
            return {
              label: { label: `/${cmd.name}`, description: cmd.source },
              kind: monaco.languages.CompletionItemKind.Function,
              detail: cmd.hint,
              documentation: cmd.description,
              insertText: `/${cmd.name} `,
              filterText: `/${cmd.name}`,
              range,
              // open the arg popup immediately after picking a command that takes one
              command: hasArgs
                ? { id: 'editor.action.triggerSuggest', title: 'arguments' }
                : undefined
            }
          })
        }
      }

      // @file mentions: token starting with @ anywhere in the text
      const atMatch = /(^|\s)(@([^\s@]*))$/.exec(before)
      if (atMatch) {
        const query = atMatch[3]
        const startColumn = position.column - atMatch[2].length
        const files = await window.claudeTerm.searchFiles(tabId, query)
        const range = new monaco.Range(
          position.lineNumber,
          startColumn,
          position.lineNumber,
          position.column
        )
        return {
          suggestions: files.map((path, i) => {
            const isDir = path.endsWith('/')
            return {
              label: path,
              kind: isDir
                ? monaco.languages.CompletionItemKind.Folder
                : monaco.languages.CompletionItemKind.File,
              // dirs: no trailing space + reopen the popup to descend a level
              insertText: `@${path}${isDir ? '' : ' '}`,
              filterText: filterFor(`@${query}`, `@${path}`),
              sortText: String(i).padStart(4, '0'),
              range,
              command: isDir ? { id: 'editor.action.triggerSuggest', title: 'descend' } : undefined
            }
          }),
          // the backend returns only the top matches for this query — force a
          // re-query on every keystroke (narrowing AND widening/backspace)
          // instead of letting monaco filter the truncated list locally
          incomplete: true
        }
      }

      return { suggestions: [] }
    }
  })

  return monaco
}

function tabIdFromModel(model: monaco.editor.ITextModel): TabId | null {
  const uri = model.uri.toString()
  return uri.startsWith('claude-term://tab/') ? uri.slice('claude-term://tab/'.length) : null
}

export function modelUriForTab(tabId: TabId): monaco.Uri {
  return monaco.Uri.parse(`claude-term://tab/${tabId}`)
}
