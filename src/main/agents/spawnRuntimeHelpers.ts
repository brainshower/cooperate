import type { CateAgentModelRef } from '../../shared/types'
import { englishT } from '../../shared/i18n'

const invalid = (message: string) => Object.assign(new Error(message), { code: 'bad-args' })

export function parseWorkerModel(model: string): CateAgentModelRef {
  const slash = model.indexOf('/')
  if (slash < 1 || slash === model.length - 1) throw invalid('Worker model must name provider/model')
  return { provider: model.slice(0, slash), model: model.slice(slash + 1) }
}

/** A model a connected provider serves. */
export interface ServedModel { provider: string; id: string }

/** The most models a refusal lists: closest names first. */
export const MODEL_CHOICES_LIMIT = 50

const keyOf = (model: ServedModel) => `${model.provider}/${model.id}`

/**
 * The `provider/model` a worker's model name means, among the models connected providers serve
 * (harness review 2026-12-16, Matt's rules). An exact `provider/model` is that one. A model name
 * one provider serves is that provider's. A name several serve is refused with each match listed,
 * even when the spawner's provider is one of them: nothing is picked behind the agent's back. A
 * name none serves is refused with the models there are. A well-formed `provider/model` from a
 * connected provider (or with no list to check against) is taken as written: a provider may serve
 * models its catalog doesn't list. Model ids may contain slashes (`openrouter/vendor/model`).
 */
export function resolveWorkerModel(requested: string, served: readonly ServedModel[]): string {
  const name = requested.trim()
  if (served.some(model => keyOf(model) === name)) return name
  const lower = name.toLowerCase()
  const byKey = served.filter(model => keyOf(model).toLowerCase() === lower)
  if (byKey.length === 1) return keyOf(byKey[0])
  let byId = served.filter(model => model.id === name)
  if (!byId.length) byId = served.filter(model => model.id.toLowerCase() === lower)
  const keys = [...new Set(byId.map(keyOf))]
  if (keys.length === 1) return keys[0]
  if (keys.length > 1) {
    throw Object.assign(new Error(englishT('agent:workerSpawn.modelAmbiguous', { model: name })), { code: 'model-ambiguous', accepted: keys })
  }
  const slash = name.indexOf('/')
  const wellFormed = slash > 0 && slash < name.length - 1
  if (wellFormed && (!served.length || served.some(model => model.provider === name.slice(0, slash)))) return name
  if (!served.length) throw Object.assign(new Error(englishT('context:spawn.reason.noProvider')), { code: 'provider-unavailable' })
  // Closest first: models whose key shares the name's leading word (`gpt` for `gpt-9`).
  const stem = (lower.split('/').pop() ?? '').split(/[-_.:\s]/)[0]
  const near = (model: ServedModel) => stem && keyOf(model).toLowerCase().includes(stem) ? 0 : 1
  const accepted = [...served].sort((a, b) => near(a) - near(b)).map(keyOf).slice(0, MODEL_CHOICES_LIMIT)
  throw Object.assign(new Error(englishT('agent:workerSpawn.modelUnknown', { model: name })), { code: 'model-unknown', accepted })
}

/** Expand trusted command templates without interpreting task text as shell code. */
export function workerCommand(template: string, task: string): string {
  if (!template.includes('{task}')) throw invalid('Terminal worker command must contain {task}')
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(task)) throw invalid('Worker task contains terminal control characters')
  let quote: "'" | '"' | undefined
  let command = ''
  for (let index = 0; index < template.length; index++) {
    if (template.startsWith('{task}', index)) {
      const singleQuoted = task.replaceAll("'", "'\\''")
      command += quote === "'" ? singleQuoted : quote === '"' ? task.replace(/[\\$`"]/g, '\\$&') : `'${singleQuoted}'`
      index += '{task}'.length - 1
      continue
    }
    const char = template[index]
    command += char
    if (char === '\\' && quote !== "'") {
      if (template.startsWith('{task}', index + 1)) throw invalid('Do not escape the task placeholder')
      if (index + 1 < template.length) command += template[++index]
    } else if (char === quote) quote = undefined
    else if (!quote && (char === "'" || char === '"')) quote = char
  }
  if (quote) throw invalid('Worker command has an unterminated quote')
  return command
}
