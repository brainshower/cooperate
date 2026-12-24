// First-party CATE_API access for terminals and agents. Reverse-endpoint
// lifecycle is owned by cateApiEndpointManager alongside extension endpoints;
// this class contributes only the user setting gate and first-party scopes.

import log from '../logger'
import { getSetting } from '../settingsFile'
import { CateApiEndpointManager, cateApiEndpointManager } from './extensionHostEndpointManager'
import type { WebContents } from 'electron'
import { cateAgentEndpointKey } from '../../shared/actorIds'
import { workspaceJoinedToServerApp } from '../serve/joinedWorkspace'
export { cateAgentEndpointKey } from '../../shared/actorIds'

const FIRST_PARTY_ID = 'terminal'
const endpointKey = (workspaceId: string): string => `first-party:${workspaceId}`

// Read-only workspace document access is shared by terminals and agents.
export const GRANTED_SCOPES: readonly string[] = [
  'workspace.read',
  'browser',
  'ui',
  'editor',
  'canvas',
  'panel',
  'terminal',
  'coding-agent',
  'search',
  // Video Support INV-09: media is read-only data every first-party agent uses.
  'media',
  // PPTX Presentations REQ-004: decks and their PDFs, like the agent's own write tool.
  'pptx',
  'pptx.write',
  'external-tools.read',
  'external-tools.control',
]

export const CATE_AGENT_GRANTED_SCOPES: readonly string[] = [
  ...GRANTED_SCOPES,
]

export interface WorkspaceCateApiEndpoint {
  port: number
  token: string
}

export class WorkspaceCateApiManager {
  private readonly cateAgentKeys = new Map<string, Set<string>>()

  constructor(private readonly endpoints = new CateApiEndpointManager()) {}

  async ensureEndpoint(workspaceId: string): Promise<WorkspaceCateApiEndpoint | null> {
    if (getSetting('cliEnabled') !== true) return null
    // A workspace joined to a server app: its processes run on the server, under
    // the server's rules; this computer's dispatch never answers them (Always-On
    // Server REQ-026 AC5, GAP-032). Fail closed until the server issues its own.
    if (workspaceJoinedToServerApp(workspaceId)) return null
    try {
      const endpoint = await this.endpoints.ensure({
        key: endpointKey(workspaceId),
        owner: 'first-party',
        extensionId: FIRST_PARTY_ID,
        workspaceId,
        listenerId: `cateapi-terminal-${workspaceId}`,
        caller: 'first-party',
        grantedScopes: [...GRANTED_SCOPES],
      })
      log.info('[workspace-cateapi] endpoint up ws=%s port=%d', workspaceId, endpoint.port)
      return { port: endpoint.port, token: endpoint.token }
    } catch (err) {
      log.warn('[workspace-cateapi] failed to open listener for %s: %O', workspaceId, err)
      return null
    }
  }

  /** Panel-bound endpoint for the embedded Cate Agent. It uses the same public
   *  scopes as terminal CLI callers while retaining native panel/worktree
   *  affinity for the direct chat session. */
  async ensureCateAgentEndpoint(
    workspaceId: string,
    panelId: string,
    originCwd: string,
    ownerWebContents?: WebContents,
  ): Promise<WorkspaceCateApiEndpoint | null> {
    if (workspaceJoinedToServerApp(workspaceId)) return null
    try {
      const endpoint = await this.endpoints.ensure({
        key: cateAgentEndpointKey(workspaceId, panelId),
        owner: 'cate-agent',
        extensionId: 'cate-agent',
        workspaceId,
        panelId,
        originCwd,
        listenerId: `cateapi-agent-${workspaceId}-${panelId}`,
        caller: 'cate-agent',
        grantedScopes: [...CATE_AGENT_GRANTED_SCOPES],
        ownerWebContents,
      })
      const keys = this.cateAgentKeys.get(workspaceId) ?? new Set<string>()
      keys.add(cateAgentEndpointKey(workspaceId, panelId))
      this.cateAgentKeys.set(workspaceId, keys)
      log.info('[workspace-cateapi] agent endpoint up ws=%s panel=%s port=%d', workspaceId, panelId, endpoint.port)
      return { port: endpoint.port, token: endpoint.token }
    } catch (err) {
      log.warn('[workspace-cateapi] failed to open agent listener for %s: %O', workspaceId, err)
      return null
    }
  }

  async claimCateAgentPanel(
    workspaceId: string,
    panelId: string,
    actorId: string,
    ownerWebContents: WebContents,
  ): Promise<{ ok: boolean; code?: string; message?: string; owner?: string }> {
    const { claimPanelAsCateAgent } = await import('./extensionHostReverse')
    return claimPanelAsCateAgent(workspaceId, panelId, actorId, ownerWebContents)
  }

  disposeCateAgentEndpoint(workspaceId: string, panelId: string): void {
    const key = cateAgentEndpointKey(workspaceId, panelId)
    this.endpoints.dispose(key)
    const keys = this.cateAgentKeys.get(workspaceId)
    keys?.delete(key)
    if (keys?.size === 0) this.cateAgentKeys.delete(workspaceId)
  }

  /** Tear down a single workspace's first-party endpoint. The local runtime never
   *  disconnects during app life, so without this every opened-then-closed
   *  workspace would leak its loopback listener + http.Server for the session. */
  disposeForWorkspace(workspaceId: string): void {
    this.endpoints.dispose(endpointKey(workspaceId))
    for (const key of this.cateAgentKeys.get(workspaceId) ?? []) {
      this.endpoints.dispose(key)
    }
    this.cateAgentKeys.delete(workspaceId)
  }

  disposeForRuntime(runtimeId: string): void {
    this.endpoints.disposeForRuntime('first-party', runtimeId)
    this.endpoints.disposeForRuntime('cate-agent', runtimeId)
  }

  disposeAll(): void {
    this.endpoints.disposeAll('first-party')
    this.endpoints.disposeAll('cate-agent')
    this.cateAgentKeys.clear()
  }
}

export const workspaceCateApi = new WorkspaceCateApiManager(cateApiEndpointManager)
