import { randomUUID } from 'node:crypto'
import type { SourceDeclaration, McpSourceDeclaration } from '../../shared/actionSchema'
import type { ItemSourceRow, McpSourceBinding } from '../../shared/extensionData'
import { getWorkspaceConfig } from '../workspaceConfigStore'
import { getWorkspaceInfo } from '../workspaceManager'
import { getInterruptStore } from '../interrupts/ipcInterrupts'
import { actorStore } from '../actorStore'
import { createAgentTools } from './agentTools'
import { toolEvents } from './toolEvents'
import { toolAllowances } from './allowances'
import { externalToolHost } from './toolHost'
import { mcpCapability, serverChoice } from './mcpSource'
import type { ExtensionHostCaller } from '../extensionData/extensionDataService'
import type { ActorAttribution } from '../../shared/types'
import { SourceError } from '../sources/fileSafety'
import { englishT, t } from '../../shared/i18n'

export async function sourceServerChoices(root: string, source: McpSourceDeclaration) {
  const off = getWorkspaceConfig(root).externalTools.off
  const result = await Promise.all(externalToolHost.list().map(async server => {
    const disabled = !server.enabled || off.includes(server.id)
    const match = serverChoice(source, server, [], disabled)
    if (!match || disabled) return match
    try { return serverChoice(source, server, await externalToolHost.sourceResources(server.id), false) }
    catch { return undefined }
  }))
  return result.filter(choice => !!choice)
}

/** The person using a panel, one identity per panel so its approval cards batch and an allowance
 *  carries from one call to the next. */
const panelActors = new Map<string, ActorAttribution>()
function panelActor(host: ExtensionHostCaller, title: string) {
  const key = JSON.stringify([host.workspaceId, host.panelId ?? null, host.extensionId ?? null])
  let actor = panelActors.get(key)
  if (!actor) panelActors.set(key, actor = { id: randomUUID(), kind: 'human', displayName: host.extensionId ?? title, color: '' })
  return actor
}

interface CallerScope { actor: ActorAttribution; workspaceId: string; panelId: string; surfaceId?: string; callerKind: 'terminal' | 'agent'; noninteractive: boolean }

function hostScope(host: ExtensionHostCaller, title: string): CallerScope | undefined {
  const panel = host.caller === 'extension'
  const actor = panel ? panelActor(host, title) : host.actor && actorStore.getActor(host.actor.id)
  if (!actor) return
  // A panel has no chat turn: its approvals last while it keeps calling, as a terminal's do.
  if (panel) toolAllowances.touchTerminal(actor.id)
  return { actor, workspaceId: host.workspaceId, panelId: host.panelId ?? actor.id, surfaceId: host.panelId,
    callerKind: host.caller === 'terminal' ? 'terminal' : 'agent', noninteractive: host.caller === 'terminal' }
}

function serverCapabilities(workspaceId: string, scope: (title: string) => CallerScope | undefined, declarations: Record<string, SourceDeclaration>,
  bindings: Record<string, McpSourceBinding>, report: (source: string, issue?: ItemSourceRow['serverProblem']) => void, record?: typeof toolEvents.record) {
  const tools = createAgentTools(externalToolHost, getInterruptStore, undefined, undefined, record)
  return Object.fromEntries(Object.entries(bindings).flatMap(([id, binding]) => {
    const source = declarations[id]
    if (source?.kind !== 'mcp') return []
    const capability = mcpCapability(source, binding, {
      server: id => externalToolHost.get(id), resources: id => externalToolHost.sourceResources(id),
      signedOut: id => externalToolHost.health(id)?.status === 'needs-sign-in',
      turnedOff: id => {
        const root = getWorkspaceInfo(workspaceId)?.rootPath
        return !!root && getWorkspaceConfig(root).externalTools.off.includes(id)
      },
      async call(server, tool, args, acceptsArgs) {
        const caller = scope(source.title)
        if (!caller) return { error: 'REFUSED_OFF: ' + englishT('extensions:mcpSources.identifyCaller') }
        return await tools.call({ ...caller, acceptsArgs, journalDataSource: source.tools.read?.includes(tool) }, server, tool, args)
      },
    })
    const checked = (method: 'read' | 'write') => async (tool: string, args: Record<string, unknown>) => {
      try {
        const result = await capability[method](tool, args)
        report(id)
        return result
      } catch (error) {
        const code = (error as { code?: string }).code
        if (code === 'unreachable' || code === 'source-missing') report(id, {
          message: error instanceof Error ? error.message : String(error), reselect: code === 'source-missing',
          signIn: externalToolHost.health(binding.serverId)?.status === 'needs-sign-in',
        })
        throw error
      }
    }
    return [[id, {read: checked('read'), write: checked('write'), status: capability.status}]]
  }))
}

export function workspaceMcpCapabilities(host: ExtensionHostCaller, declarations: Record<string, SourceDeclaration>, bindings: Record<string, McpSourceBinding>, report: (source: string, issue?: ItemSourceRow['serverProblem']) => void) {
  return serverCapabilities(host.workspaceId, title => hostScope(host, title), declarations, bindings, report, toolEvents.record)
}

/** Skill trials read through the first connected server offering every tool a source declares,
 *  never prompting (REQ-048). The trial is a dry run: a tool that changes data never runs as a
 *  read, and a write never leaves the trial.
 *  A source with no such server is left out, so its actions say it is not connected. */
export async function trialMcpSources(workspaceId: string, root: string, declarations: Record<string, SourceDeclaration>) {
  const bindings: Record<string, McpSourceBinding> = {}
  for (const [id, source] of Object.entries(declarations)) {
    if (source.kind !== 'mcp') continue
    const server = (await sourceServerChoices(root, source)).find(choice => choice.settings.every(setting => setting.write || setting.setting !== 'off'))
    if (!server) continue
    const data = server.datasets[0]
    bindings[id] = { serverId: server.id, serverName: server.name, dataset: data?.id ?? null, dataName: data?.name ?? server.name, access: source.access }
  }
  const actor: ActorAttribution = { id: 'skill-trial:' + randomUUID(), kind: 'agent', displayName: t('extensions:mcpSources.trialActor'), color: '' }
  const capabilities = serverCapabilities(workspaceId, () => ({ actor, workspaceId, panelId: actor.id, callerKind: 'terminal', noninteractive: true }), declarations, bindings, () => {})
  return Object.fromEntries(Object.entries(capabilities).map(([id, capability]) => [id, {
    read: capability.read, status: capability.status,
    write: async () => { throw new SourceError('read-only', { key: 'extensions:mcpSources.trialNeverWrites' }) },
  }]))
}
