import { NO_AWAKE_SCHEDULE } from 'claude-term-protocol'
import type { AppSettings, AppSettingsPatch } from './types'

export const SETTINGS_DEFAULTS: AppSettings = {
  tabKeysPerWindow: true,
  restoreWindowBounds: true,
  awakeUntil: null,
  awakeScreen: false,
  awakeSchedule: NO_AWAKE_SCHEDULE,
  awakeScheduleApplied: null,
  ciPolling: true,
  behindThreshold: 20,
  reviewQueue: true,
  claudeEditModel: 'sonnet',
  jiraTicketStatus: false,
  claudeRelay: true,
  notify: {
    enabled: true,
    onlyWhenUnfocused: false,
    sound: true,
    prApproved: true,
    prChanges: true,
    prComments: true,
    prMerged: true,
    ciFailed: true,
    ciFixed: true,
    e2eFailed: true,
    ticketMoved: true,
    readyToMerge: true,
    reviewRequested: true,
    needsInput: false
  },
  workContexts: [
    {
      id: 'mendrix',
      name: 'MendriX',
      jira: { excludeStatuses: ['Deploy', 'Beta', 'Done'] },
      bitbucketWorkspaces: ['mendrix', 'mendrixmobile'],
      github: false
    },
    { id: 'personal', name: 'Personal', jira: null, bitbucketWorkspaces: [], github: true }
  ],
  board: { context: 'all', hiddenLanes: [], hiddenKinds: [], showHandedOff: false, sort: 'newest' },
  boardWatch: true,
  promptBox: false,
  worktreeSetup: {},
  projectColors: {}
}

/** Apply a patch; `notify` merges per key so one switch never resets the rest. */
export function mergeSettings(base: AppSettings, patch: AppSettingsPatch): AppSettings {
  return { ...base, ...patch, notify: { ...base.notify, ...patch.notify } }
}
