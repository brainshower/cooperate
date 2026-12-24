import type { Actor, WorkerOutcome, WorkerUsage } from './types'
import type { MessageRef } from './i18n'

export interface WorkerSpec {
  goal: string
  role: string
  persona?: string
  task?: string
  cardIds?: string[]
  board?: string
  model?: string
  tools?: string[]
  grants?: Array<'spawn'>
  name?: string
  host?: 'pi' | 'terminal'
  lifetime?: 'one-shot' | 'persistent'
  narrative?: string
}
export interface SpawnCaller { actor: Actor; workspaceId: string; sessionKey: string; panelId?: string; journalToolCallId?: string; /** Internal native-session snapshot, never a WorkerSpec field. */ nativeTools?: string[] }
export interface WorkerResult {
  /** Physical host panel; completion does not close it. Absent in older results. */
  panelId?: string
  actorId: string; displayName: string; role: string; parentActorId: string
  outcome: WorkerOutcome; outcomeSource: 'declared' | 'derived'; summary: string
  cardsReleased: string[]; cards: string[]; panelsKept: string[]; narrative?: string
  startedAt: number; endedAt: number; usage?: WorkerUsage
  /** A clean finish (`done` with report_outcome): the panels it closed, and the deliverables it
   *  kept open, by panel ID. */
  panelsClosed?: string[]; deliverables?: string[]
}
export interface SpawnedWorker { actorId: string; panelId: string; displayName: string; notice?: string }
export interface PendingWorkers { pending: true; done: WorkerResult[]; running: Array<{ actorId: string; panelId?: string; displayName: string; role: string; elapsedMs: number }> }

export interface HumanSpawnRole {
  name: string; description: string; model?: string
  host?: 'pi' | 'terminal'; lifetime?: 'one-shot' | 'persistent'
}
export interface HumanSpawnOptions {
  roles: HumanSpawnRole[]
  models: import('./types').CodingModelDescriptor[]
  defaultModel?: string
  /** The server's answer for a workspace joined to a server app: its boards aren't read here,
   *  so the dialog's Cards and Board choices are off (Always-On Server GAP-075). */
  joined?: true
}
export interface HumanSpawnRequest {
  workspaceId: string; panelId?: string; count: number; spec: WorkerSpec
}
export type HumanSpawnReply = { ok: true; workers: SpawnedWorker[] } | { ok: false; code: string; message: string; messageRef?: MessageRef }

export interface PauseState { workspace: boolean; teams: string[]; actors: string[]; workingActorIds?: string[] }
export type PauseScope = 'workspace' | { team: string } | { actor: string }
