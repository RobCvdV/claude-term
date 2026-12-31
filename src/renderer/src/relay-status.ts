import type { RelayState, RelayStatus } from '../../shared/relay'

export function relayTone(state: RelayState): string {
  if (state === 'ready') return 'tone-green'
  if (state === 'starting') return 'tone-blue'
  if (state === 'signin') return 'tone-orange'
  return state === 'error' ? 'tone-red' : 'tone-dim'
}

const LABELS: Record<RelayState, string> = {
  off: 'paused',
  idle: 'starts with the first lookup',
  starting: 'starting…',
  ready: 'connected',
  signin: 'needs a sign-in',
  error: 'not connected'
}

export function relayLabel({ state, message }: RelayStatus): string {
  const why = (state === 'error' || state === 'signin') && message ? `: ${message}` : ''
  return LABELS[state] + why
}
