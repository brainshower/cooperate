// =============================================================================
// The app's one installed-extension registry (agentExtensions.ts), wired to the
// rest of main: the panel platform's caches and servers, the agent that asked,
// Needs input for a terminal caller's request, and extension data upgrades.
// Collaborators are imported when used, so this module stays cheap to import.
// =============================================================================

import { app } from 'electron'
import path from 'path'
import log from '../logger'
import { BUILTIN_COMMAND_NAMES } from '../../shared/actionSchema'
import { PANEL_DEFINITIONS } from '../../shared/panels'
import { extensionChangeNotes, noteExtensionChanges } from './extensionChangeNotes'
import { createAgentExtensions, type AgentExtensions } from './agentExtensions'
import { extensionChangeEvent } from '../journal/extensionEvents'
import { recordJournalEvent } from '../journal/captureRuntime'

let instance: AgentExtensions | null = null

/** Ids an extension can't take: the built-in panel types and their tool names. */
export const RESERVED_EXTENSION_IDS = [...new Set([...Object.keys(PANEL_DEFINITIONS), ...BUILTIN_COMMAND_NAMES])]

async function notifyAgent(actorId:string,message:string,wake:boolean|'next-turn') {
  if (wake === 'next-turn') {
    extensionChangeNotes.deliver(actorId,message)
    return
  }
  const { codingManager } = await import('../../agent/main/codingManager')
  if (!codingManager.hasActorSession(actorId)) return
  if (wake) await codingManager.wakeActor(actorId, message)
  else await codingManager.deliverActorMessage(actorId, message)
}

export function installedExtensions(): AgentExtensions {
  if (instance) return instance
  instance = createAgentExtensions({
    dir: path.join(app.getPath('userData'), 'extensions'),
    logger: log,
    skillTrials:async (declaration,folder,caller)=>{
      const {getWorkspaceInfo} = await import('../workspaceManager')
      const workspace = getWorkspaceInfo(caller.workspaceId)
      const {runInstalledSkillTrials} = await import('./skillTrials')
      const model = caller.chat && caller.actorId
        ? (await import('../../agent/main/codingManager')).codingManager.actorModel(caller.actorId)
        : null
      return runInstalledSkillTrials(declaration,folder,workspace?.rootPath ?? caller.cwd ?? folder,caller.workspaceId,model)
    },
    reservedIds: RESERVED_EXTENSION_IDS,
    upgradeExports: async source => (await import('../extensionData/upgrade')).upgradeModuleExports(source),
    invalidate: async id => { await (await import('./ExtensionManager')).extensionManager.extensionCodeChanged(id) },
    stopServers: async id => { await (await import('./ExtensionServerManager')).extensionServerManager.stopForExtension(id) },
    notifyAgent,
    openApprovalRequest: approval => approvalRequests?.open(approval),
    closeApprovalRequest: (interruptId, outcome) => { approvalRequests?.close(interruptId, outcome) },
    upgradeItems: async id => { await (await import('../extensionData/extensionDataService')).upgradeExtensionItems(id) },
  })
  instance.load()
  noteExtensionChanges(instance,(actor,note)=>{void notifyAgent(actor,note,'next-turn')})
  const registry = instance
  registry.subscribe(change => {
    const item = registry.entry(change.id)
    const event = item && extensionChangeEvent(change.kind, item)
    if (event) recordJournalEvent(event)
    if (!['installed','replaced','removed','ready'].includes(change.kind)) return
    void import('../../skills/main/skillsChanges').then(({notifySkillsAdded})=>notifySkillsAdded({scope:'global',cwd:''}))
  })
  return instance
}

/** Needs input rows for requests from callers with no chat; set once the interrupt store exists. */
let approvalRequests: { open(approval: import('../../shared/extensionData').ExtensionApproval): string | undefined; close(interruptId: string, outcome: 'accept' | 'decline' | 'cancel'): void } | null = null
export function setApprovalRequests(requests: NonNullable<typeof approvalRequests>): void { approvalRequests = requests }

/** For tests. */
export function resetInstalledExtensions(next: AgentExtensions | null = null): void { instance = next }
