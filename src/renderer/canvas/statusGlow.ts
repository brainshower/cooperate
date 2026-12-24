import type { AgentStatus } from '../../shared/agentOverview'
// REQ-024 (Research §4.5.1): the glow keeps the same on-screen size at every
// zoom (Pi Agent Panel Build Spec §C-3 / §B.5) by dividing each length by the
// world's `--zoom` custom property in CSS, instead of taking a zoom argument —
// which made every CanvasNode (and every panel body beneath it) re-render on
// every zoom frame just to recompute three lengths.
const z = (px: number): string => `calc(${px}px / var(--zoom, 1))`
export function statusGlow(status: AgentStatus): string {
  const rules = { working: ['status-working', 1, 40, 22, 3, 20], 'waiting-on-sub-agents': ['status-waiting', 1, 45, 24, 4, 22], 'needs-input': ['status-needs-input', 1.5, 85, 34, 10, 42], failed: ['status-failed', 1.5, 80, 30, 8, 34] } as const
  if (status === 'idle' || status === 'closed' || status === 'waiting-on-user') return ''
  const [token, rim, rimAlpha, blur, spread, alpha] = rules[status]
  return `0 0 0 ${z(rim)} color-mix(in srgb, var(--${token}) ${rimAlpha}%, transparent), 0 0 ${z(blur)} ${z(spread)} color-mix(in srgb, var(--${token}) ${alpha}%, transparent)`
}
