import type { Runtime } from '../../main/runtime/types'
import type { CateAgentModelRef } from '../../shared/types'
import { lastAssistantMessage, lastAssistantText } from '../../shared/agentMessages'
import { costs } from '../../main/agents/costs'
import { authManager } from './authManager'
import { auxiliaryUsage } from './agentNaming'
import { checkSessionModel } from './modelDiscovery'
import { PiRpcClient } from './piRpcClient'

interface TimelineModel {
  actorId: string
  runtime: Runtime
  cwd: string
  agentDir: string
  model: CateAgentModelRef
}

let scripted = 0

export async function askTimeline(options: TimelineModel, prompt: string): Promise<string> {
  if (process.env.CATE_E2E === '1' && process.env.CATE_E2E_TIMELINE) {
    const answers: string[] = JSON.parse(process.env.CATE_E2E_TIMELINE)
    return answers[Math.min(scripted++, answers.length-1)]
  }
  const { runtime, cwd, agentDir, model, actorId } = options
  const client = new PiRpcClient(runtime,{
    cwd, provider:model.provider, model:model.model, env:{ PI_CODING_AGENT_DIR:agentDir },
    args:['--no-session','--no-tools','--no-extensions','--no-skills','--no-prompt-templates','--no-context-files','--thinking','off'],
  })
  let fail!: (error: unknown) => void
  let answer!: (text: string) => void
  const reply = new Promise<string>((resolve,reject) => { answer=resolve; fail=reject })
  const offEvent = client.onEvent(value => {
    const event = value as { type:string; messages?:unknown }
    if (event.type !== 'agent_end') return
    const message = lastAssistantMessage(event.messages)
    if (message?.stopReason === 'error') fail(new Error(String(message.errorMessage)))
    else answer(lastAssistantText(event.messages))
  })
  const offExit = client.onExit((_code,stderr) => fail(new Error(stderr)))
  let expired = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const run = async () => {
    await client.start()
    if (expired) { await client.stop(); return '' }
    await checkSessionModel(client,model)
    await client.prompt(prompt)
    const result = await reply
    const usage = auxiliaryUsage(await client.getSessionStats().catch(() => null))
    if (usage) {
      if (await authManager.connectionType(model.provider).catch(() => undefined) !== 'api_key') delete usage.cost
      costs.recordAuxiliary(actorId,usage)
    }
    return result
  }
  void reply.catch(() => {}) // A process can exit before its prompt acknowledgment.
  try {
    return await Promise.race([run(),new Promise<never>((_,reject) => {
      timer=setTimeout(() => { expired=true; reject(new Error()) },90_000)
    })])
  } finally {
    clearTimeout(timer)
    offEvent()
    offExit()
    await client.stop().catch(() => {})
  }
}
