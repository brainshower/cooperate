import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { MODEL_CHOICES_LIMIT, parseWorkerModel, resolveWorkerModel, workerCommand } from './spawnRuntimeHelpers'

describe('worker launch arguments', () => {
  it.each(['{task}', "'{task}'", '"{task}"'])('keeps shell syntax literal in %s placeholders', placeholder => {
    const task = "Quotes ' and \"; $(printf injected) `printf injected` $HOME \\ and\nnewlines"
    const command = workerCommand(`printf '%s' ${placeholder}`, task)
    expect(execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' })).toBe(task)
  })
  it('rejects terminal controls, escaped placeholders and malformed commands before typing', () => {
    expect(() => workerCommand('pi -p {task}', 'text\u001b[1D')).toThrow('control')
    expect(() => workerCommand('pi -p \\{task}', 'task')).toThrow('escape')
    expect(() => workerCommand("pi -p '{task}", 'task')).toThrow('unterminated')
    expect(() => workerCommand('pi', 'task')).toThrow('contain {task}')
  })
  it('preserves provider-scoped model identifiers', () => {
    expect(parseWorkerModel('openrouter/vendor/model')).toStrictEqual({ provider: 'openrouter', model: 'vendor/model' })
    expect(() => parseWorkerModel('model')).toThrow('provider/model')
    expect(() => parseWorkerModel('provider/')).toThrow('provider/model')
  })
})

describe('a worker model name resolves to the provider that serves it', () => {
  const served = [
    { provider: 'anthropic', id: 'claude-sonnet-4' },
    { provider: 'openrouter', id: 'anthropic/claude-sonnet-4' },
    { provider: 'openai', id: 'gpt-5' },
    { provider: 'azure', id: 'gpt-5' },
    { provider: 'local', id: 'qwen3-coder' },
  ]
  const refusal = (requested: string, models = served) => {
    try { resolveWorkerModel(requested, models) } catch (error) { return error as Error & { code?: string; accepted?: string[] } }
    throw new Error(`${requested} resolved`)
  }

  it('takes an exact provider/model, and a name only one provider serves as that provider\'s', () => {
    expect(resolveWorkerModel('openai/gpt-5', served)).toBe('openai/gpt-5')
    expect(resolveWorkerModel('qwen3-coder', served)).toBe('local/qwen3-coder')
    expect(resolveWorkerModel('Qwen3-Coder', served)).toBe('local/qwen3-coder')
    // An id with a slash is matched whole: here it is both anthropic's key and openrouter's id,
    // and the exact provider/model wins, so the agent's retry with a listed choice resolves.
    expect(resolveWorkerModel('anthropic/claude-sonnet-4', served)).toBe('anthropic/claude-sonnet-4')
    expect(resolveWorkerModel('openrouter/anthropic/claude-sonnet-4', served)).toBe('openrouter/anthropic/claude-sonnet-4')
  })

  it('refuses a name several providers serve, listing each, and picks none of them', () => {
    const error = refusal('gpt-5')
    expect(error.code).toBe('model-ambiguous')
    expect(error.accepted).toStrictEqual(['openai/gpt-5', 'azure/gpt-5'])
    expect(error.message).toContain("'gpt-5'")
  })

  it('refuses a name no provider serves, listing the models there are, closest first and capped', () => {
    const error = refusal('gpt-9')
    expect(error.code).toBe('model-unknown')
    expect(error.accepted).toStrictEqual(['openai/gpt-5', 'azure/gpt-5', 'anthropic/claude-sonnet-4', 'openrouter/anthropic/claude-sonnet-4', 'local/qwen3-coder'])
    const many = Array.from({ length: 80 }, (_, index) => ({ provider: 'p', id: `m${index}` }))
    expect(refusal('nothing-like-it', many).accepted).toHaveLength(MODEL_CHOICES_LIMIT)
    // A provider/model from a provider that isn't connected is unknown too.
    expect(refusal('mistral/large').code).toBe('model-unknown')
  })

  it('takes a well-formed provider/model from a connected provider as written, and with no list to check', () => {
    expect(resolveWorkerModel('local/qwen3-next', served)).toBe('local/qwen3-next')
    expect(resolveWorkerModel('faux/faux-1', [])).toBe('faux/faux-1')
    expect(refusal('faux-1', []).code).toBe('provider-unavailable')
  })
})
