/** Cate's own process session is the only session allowed to exercise human authority. */
export const HUMAN_PROCESS_SESSION_KEY = 'human:process'

/** Temporary creator value used only until the persistent human actor id is available. */
export const PANEL_CREATOR_SENTINEL = HUMAN_PROCESS_SESSION_KEY

/** Stable identity shared by a pi actor and its panel-bound CATE_API endpoint. */
export function cateAgentEndpointKey(workspaceId: string, panelId: string): string {
  return `cate-agent:${workspaceId}:${panelId}`
}

/** Full persisted actor identities issued for terminal agents, Cate Agents and humans. */
export function isActorId(value: unknown): value is string {
  return typeof value === 'string' && /^(?:(?:agent|cate-agent):[^:\s]+:[^\s]+|human:[^:\s]+)$/.test(value)
}
