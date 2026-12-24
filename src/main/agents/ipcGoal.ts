import { ipcMain } from 'electron'
import { AGENT_SET_GOAL } from '../../shared/ipc-channels'
import { humanWindowSessionKey } from '../interrupts/ipcInterrupts'
import { agentGoal } from './agentGoalRuntime'

export function registerGoalHandlers() {
  ipcMain.handle(AGENT_SET_GOAL, (event, actorId: string, goal: string) => {
    humanWindowSessionKey(event)
    return agentGoal.setByHuman(actorId, goal)
  })
}
