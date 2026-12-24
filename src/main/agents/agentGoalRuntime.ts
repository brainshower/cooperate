import { actorStore } from '../actorStore'
import { createAgentGoalService } from './agentGoal'

export const agentGoal = createAgentGoalService(actorStore)

// Goal service refuses before publishing; only accepted changes reach the writer.
agentGoal.subscribe(record => {
  void import('./chatEventRecording').then(module => module.recordGoalChange(record))
    .catch(error => import('../logger').then(({ default: log }) => log.error('[chat-event] goal persistence failed: %O', error)))
})
