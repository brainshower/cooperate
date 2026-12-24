// =============================================================================
// Agent hook event forwarding — the main-process leg of the push-based agent
// hook stream. Each connected runtime's daemon ingests + normalizes hook
// events from the agent CLIs running in its terminals (see
// src/runtime/capabilities/agentHooks.ts); this module subscribes to every
// runtime's stream and re-emits each event to the window that owns the
// terminal, mirroring how SHELL_AGENT_SESSION_UPDATE flows today.
//
// Each event is also fed to the session-stamp tracker (agentSessionStamps.ts),
// the main-side consumer that keeps the terminal-restore stamp current; the
// renderer additionally gets the raw subscription surface
// (onShellAgentHookEvent) for its own features.
// =============================================================================

import { recordJournalEvent, optimizationCaptureActive } from '../journal/captureRuntime'
import { terminalAgentJournal } from '../journal/terminalEvents'
import { toolAllowances } from '../externalTools/allowances'
import { ipcMain } from 'electron'
import { englishText } from '../../shared/i18n'
import { AGENT_HOOKS_INSPECT, SHELL_AGENT_HOOK_EVENT } from '../../shared/ipc-channels'
import type { AgentHookAgentState, AgentHookEvent } from '../../shared/agentHooks'
import { runtimes } from '../runtime/runtimeManager'
import { parseLocator, type RuntimeId } from '../../shared/runtimeLocator'
import { bindDetectedTerminalAgent, getTerminalContext, getTerminalOwner } from './terminal'
import { AGENTS } from '../../shared/agents'
import { actorColor, NEUTRAL_ACTOR_COLOR } from '../../shared/colors'
import { getInterruptStore } from '../interrupts/ipcInterrupts'
import { sendToWindow } from '../windowRegistry'
import { ingestAgentSessionStamp } from './agentSessionStamps'
import { recordTerminalWorking } from '../agents/actorWorking'
import { actorActivity } from '../actorActivity'
import { codingAgentRunBook } from '../workspaceModel/codingAgentRuns'

const unsubs = new Map<RuntimeId, () => void>()

/**
 * Inspect a workspace's per-agent hook-file injection for the Settings UI. The
 * work happens in the agent-hooks capability on whichever host owns the
 * workspace (local daemon or a remote one), so it is correct for remote
 * workspaces too — main just resolves the runtime and forwards the cwd.
 */
export async function inspectAgentHooks(locator: string): Promise<AgentHookAgentState[]> {
  const { runtimeId, path: cwd } = parseLocator(locator)
  if (!cwd) return []
  try {
    return await runtimes.resolve(runtimeId).agentHooks.inspectWorkspace(cwd)
  } catch {
    return [] // runtime not connected / inspection failed — no state to show
  }
}

/** Subscribe to each runtime's hook stream as it connects (LOCAL and remote
 *  alike; a reconnect resubscribes on the fresh RemoteRuntime). Call once at
 *  startup, before ensureLocalRuntime kicks off the LOCAL connect. */
export function registerAgentHookForwarding(): void {
  // Settings UI: report a workspace's current per-agent injection state.
  ipcMain.handle(AGENT_HOOKS_INSPECT, (_event, locator: string) => inspectAgentHooks(locator))

  runtimes.onConnected((id, runtime) => {
    unsubs.get(id)?.()
    unsubs.set(
      id,
      runtime.agentHooks.subscribe((event: AgentHookEvent) => {
        codingAgentRunBook.agentEvent(event.terminalId, event.kind)
        // Events are correlated daemon-side via CATE_TERMINAL_ID; a terminal
        // that has no owner (already closed, or an id we never spawned) drops.
        const ownerWindowId = getTerminalOwner(event.terminalId)
        if (ownerWindowId == null) return
        let actor
        try {
          actor = bindDetectedTerminalAgent(event.terminalId, event.agentId)
        } catch (error) {
          if ((error as { code?: unknown }).code !== 'name-taken') throw error
        }
        if (actor) {
          toolAllowances.terminalHook(actor.id, event.kind)
          if (event.kind === 'turn-start' || event.kind === 'turn-resume') {
            actorActivity.arm(actor.id, 'active')
          } else if (event.kind === 'turn-end') {
            actorActivity.arm(actor.id, 'idle')
          } else if (event.kind === 'session-end') {
            actorActivity.clear(actor.id)
          }
        }
        const context = getTerminalContext(event.terminalId)
        if (context) {
          if (actor) {
            recordTerminalWorking(actor.id, context.workspaceId, event.kind)
            if (optimizationCaptureActive()) {
              const detection = terminalAgentJournal.observe({ ws: context.workspaceId, panel: context.panelId }, event, actor.id)
              if (detection) recordJournalEvent(detection)
            } else terminalAgentJournal.close(event.terminalId)
          }
          const store = getInterruptStore()
          const pending = store.listPending().filter(record => record.source === 'terminal-hook' && record.terminalId === event.terminalId)
          if (event.kind === 'permission-wait' && pending.length === 0) {
            store.create({
              workspaceId: context.workspaceId, askerPanelId: context.panelId, terminalId: event.terminalId,
              actor: actor
                ? { id: actor.id, displayName: actor.displayName, kind: actor.kind, color: actorColor(actor) }
                : { id: `terminal-hook:${event.terminalId}`, displayName: AGENTS.find(agent => agent.id === event.agentId)?.displayName ?? event.agentId, kind: 'agent', color: NEUTRAL_ACTOR_COLOR },
              source: 'terminal-hook', reason: 'authorize', affordances: {},
              // Readers of the stored record keep the English; windows and the notification show it from the resource, by source.
              payload: { message: englishText({ key: 'context:interrupts.needsInput.summary.terminalPermission' }) },
            })
          } else if (event.kind === 'turn-resume' || event.kind === 'turn-end' || event.kind === 'session-end') {
            for (const record of pending) {
              store.resolve(record.id, event.kind === 'session-end' ? 'cancel' : 'accept', event.kind === 'session-end' ? { cancelledBy: 'asker-exit' } : {})
            }
          }
        }
        ingestAgentSessionStamp(runtime, event)
        try {
          sendToWindow(ownerWindowId, SHELL_AGENT_HOOK_EVENT, event.terminalId, event)
        } catch { /* window gone */ }
      }),
    )
  })
  runtimes.onDisconnected((id) => {
    unsubs.get(id)?.()
    unsubs.delete(id)
  })
}
