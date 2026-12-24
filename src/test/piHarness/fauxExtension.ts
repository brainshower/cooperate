import { writeFile } from 'node:fs/promises'
import path from 'node:path'

export type FauxStep =
  | { type: 'handoff'; kind: 'map' | 'board'; then: string }
  | { type: 'message'; text?: string; thinking?: string; stopReason?: 'stop' | 'error'; errorMessage?: string }
  | { type: 'read'; path: string; then: string }
  | { type: 'tool'; name: string; args: Record<string, unknown>; resultIncludes: string; then: string; continue?: boolean; text?: string }

/** Writes a Pi extension which registers pi-ai's in-process faux provider. */
export async function writeFauxExtension(dir: string, steps: FauxStep[], tokensPerSecond = 0, tokenSize = 64): Promise<string> {
  const extensionPath = path.join(dir, 'faux-provider.ts')
  const stepsPath = path.join(dir, 'faux-steps.json')
  const capturePath = path.join(dir, 'faux-system-prompt.txt')
  await writeFile(stepsPath, JSON.stringify(steps))
  const source = `
import { createFauxCore, fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall, getCurrentSystemPrompt, getCurrentTools } from '@earendil-works/pi-ai'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'

export default function (pi) {
  const specs = JSON.parse(readFileSync(${JSON.stringify(stepsPath)}, 'utf8'))
  pi.on('before_agent_start', (event) => {
    writeFileSync(${JSON.stringify(capturePath)}, event.systemPrompt ?? '')
    writeFileSync(${JSON.stringify(path.join(dir, 'faux-active-tools.json'))}, JSON.stringify(pi.getActiveTools()))
  })
  const responses = []
  for (const spec of specs) {
    if (spec.type === 'handoff') {
      responses.push((context) => {
        const text = JSON.stringify(context.messages.filter(message => message.role !== 'system'))
        const id = text.match(new RegExp(spec.kind === 'map' ? 'map_[a-zA-Z0-9]+' : 'brd_[a-zA-Z0-9]+'))?.[0]
        const ids = [...new Set(text.match(new RegExp(spec.kind === 'map' ? 'nod_[a-zA-Z0-9]+' : 'crd_[a-zA-Z0-9]+', 'g')) ?? [])]
        return fauxAssistantMessage([fauxToolCall(spec.kind + '_changes', { [spec.kind]: id }, { id: 'delta' }), ...ids.map((item, i) => fauxToolCall(spec.kind + '_read', { [spec.kind === 'map' ? 'id' : 'card']: item }, { id: 'read-' + i }))])
      })
      responses.push(fauxAssistantMessage(spec.then))
      continue
    }
    if (spec.type === 'read' || spec.type === 'tool') {
      const name = spec.type === 'read' ? 'read' : spec.name
      const args = spec.type === 'read' ? { path: spec.path } : spec.args
      const expected = spec.type === 'read' ? spec.then : spec.resultIncludes
      const then = spec.type === 'read' ? 'tool-result-observed:' + spec.then : spec.then
      responses.push(fauxAssistantMessage([...(spec.text ? [fauxText(spec.text)] : []), fauxToolCall(name, args, { id: 'scripted-tool' })]))
      // Team workers may perform several tools before their first settled turn.
      if (spec.type === 'tool' && spec.continue) continue
      responses.push((context) => {
        const result = context.messages.filter((message) => message.role === 'toolResult').at(-1)
        const text = result?.content?.map((part) => part.type === 'text' ? part.text : '').join('') ?? ''
        return fauxAssistantMessage(text.includes(expected) ? then : 'tool-result-missing')
      })
      continue
    }
    const content = []
    if (spec.thinking) content.push(fauxThinking(spec.thinking))
    if (spec.text) content.push(fauxText(spec.text))
    responses.push(fauxAssistantMessage(content, { stopReason: spec.stopReason, errorMessage: spec.errorMessage }))
  }
  const faux = createFauxCore({
    provider: 'faux',
    api: 'faux',
    tokensPerSecond: ${tokensPerSecond},
    tokenSize: { min: ${tokenSize}, max: ${tokenSize} },
    models: [
      { id: 'faux-1', name: 'Faux 1', reasoning: true },
      { id: 'faux-basic', name: 'Faux Basic', reasoning: false },
      { id: 'faux-max', name: 'Faux Max', reasoning: true },
    ],
  })
  faux.setResponses(responses)
  pi.on('agent_settled', () => writeFileSync(${JSON.stringify(path.join(dir, 'faux-pending.json'))}, JSON.stringify(faux.getPendingResponseCount())))
  pi.registerProvider('faux', {
    baseUrl: 'http://localhost:0',
    apiKey: 'offline',
    api: faux.api,
    streamSimple: (model, context, options) => {
      // Pi 0.87 stores the prompt and tool declarations in system messages.
      // Keep the capture fields stable for the harness assertions.
      const systemPrompt = getCurrentSystemPrompt(context.messages)
      const capturePath = ${JSON.stringify(path.join(dir, 'faux-model-context.json'))}
      writeFileSync(capturePath + '.' + process.pid, JSON.stringify({ ...context, systemPrompt, tools: getCurrentTools(context.messages) }))
      renameSync(capturePath + '.' + process.pid, capturePath)
      // The prompt after every extension's before_agent_start handler ran.
      writeFileSync(${JSON.stringify(path.join(dir, 'faux-final-system-prompt.txt'))}, systemPrompt)
      return faux.streamSimple(model, context, options)
    },
    models: faux.models.map(model => model.id === 'faux-max' ? { ...model, thinkingLevelMap: { xhigh: 'xhigh', max: 'max' } } : model),
  })
}
`
  await writeFile(extensionPath, source)
  return extensionPath
}
