import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentLifecycleController, createAgentLifecycle, projectActorActivity, reduceAgentLifecycle, runAgentTurn } from './agentLifecycle'
import { agentErrorCode, agentFailure, failureOf } from '../../shared/agentErrorMessage'

const event = (stopReason: string, errorMessage?: string) => ({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: stopReason }], stopReason, errorMessage } })
const dialog = (id: string, timeout?: number) => ({ type: 'extension_ui_request', method: 'input', id, timeout })
const working = () => reduceAgentLifecycle(createAgentLifecycle(), { type: 'prompt-sent' }, 0)
function setup() {
  const order: string[] = []
  const client = {
    clearQueue: vi.fn(async () => { order.push('clear_queue'); return { steering: ['s'], followUp: ['f'] } }),
    writeRaw: vi.fn(() => { order.push('cancel') }),
    abort: vi.fn(() => { order.push('abort'); return new Promise<void>(() => {}) }),
  }
  const publish = vi.fn()
  const controller = new AgentLifecycleController(client, { publish }, { now: () => Date.now(), setTimeout, clearTimeout })
  return { client, publish, controller, order }
}
afterEach(() => vi.useRealTimers())

describe('Cate lifecycle reducer', () => {
  it('T-U-3b.2.01 starts idle without dialogs', () => expect(createAgentLifecycle()).toMatchObject({ state: 'idle', openDialogs: 0 }))
  it('T-U-3b.2.02 starts once on prompt or agent_start', () => {
    const w = working()
    expect(w.state).toBe('working')
    expect(reduceAgentLifecycle(createAgentLifecycle(), { type: 'agent_start' }, 0).state).toBe('working')
    expect(reduceAgentLifecycle(w, { type: 'agent_start' }, 0)).toStrictEqual(w)
  })
  it('T-U-3b.2.03 intermediate events never finish working or waiting', () => {
    for (const initial of [working(), reduceAgentLifecycle(working(), dialog('a'), 0)]) {
      for (const type of ['turn_start', 'turn_end', 'agent_end', 'auto_retry_start', 'auto_retry_end', 'compaction_start', 'compaction_end', 'summarization_retry_scheduled', 'summarization_retry_attempt_start', 'summarization_retry_finished', 'queue_update', 'message_start', 'message_update', 'message_end']) {
        for (const willRetry of [true, false]) expect(reduceAgentLifecycle(initial, { type, willRetry }, 0).state).toBe(initial.state)
      }
    }
  })
  it.each([
    ['T-U-3b.2.04', 'stop', 'settled'], ['T-U-3b.2.05', 'error', 'failed'], ['T-U-3b.2.06', 'aborted', 'aborted'],
    ...['pending', 'deferred', 'toolUse', 'length', 'future'].map(reason => ['T-U-3b.2.07', reason, 'settled']),
  ])('%s classifies %s as %s', (_id, reason, expected) => {
    const state = reduceAgentLifecycle(reduceAgentLifecycle(working(), event(reason, 'boom'), 0), { type: 'agent_settled' }, 0)
    expect(state.state).toBe(expected)
    expect(state.errorMessage).toBe('boom')
    if (reason === 'error') expect(reduceAgentLifecycle(reduceAgentLifecycle(working(), event(reason), 0), { type: 'agent_settled' }, 0).errorMessage).toBe('agent error')
  })
  it('T-U-3b.2.08 requested stop overrides every stop reason and retains errorMessage', () => {
    for (const reason of ['toolUse', 'error']) {
      const stopped = reduceAgentLifecycle(working(), { type: 'stop-requested' }, 0)
      const settled = reduceAgentLifecycle(reduceAgentLifecycle(stopped, event(reason, 'boom'), 0), { type: 'agent_settled' }, 0)
      expect(settled.state).toBe('aborted')
      expect(settled.errorMessage).toBe('boom')
    }
  })
  it('T-U-3b.2.09 unexpected exit fails working and waiting', () => {
    for (const initial of [working(), reduceAgentLifecycle(working(), dialog('a'), 0)]) expect(reduceAgentLifecycle(initial, { type: 'process-exited', message: 'crash' }, 0)).toMatchObject({ state: 'failed', errorMessage: 'crash', openDialogs: 0 })
  })
  it('T-U-3b.2.10 next prompt clears the previous outcome', () => {
    for (const reason of ['stop', 'aborted', 'error']) {
      const ended = reduceAgentLifecycle(reduceAgentLifecycle(working(), event(reason), 0), { type: 'agent_settled' }, 0)
      expect(reduceAgentLifecycle(ended, { type: 'prompt-sent' }, 0)).toMatchObject({ state: 'working', lastAssistant: null, stopRequested: false })
    }
  })
  it('T-U-3b.2.11 only blocking methods open dialogs', () => {
    for (const method of ['select', 'confirm', 'input', 'editor', 'notify', 'setStatus', 'setWidget', 'setTitle', 'set_editor_text']) {
      const blocking = ['select', 'confirm', 'input', 'editor'].includes(method)
      expect(reduceAgentLifecycle(working(), { ...dialog('a'), method }, 0)).toMatchObject({ state: blocking ? 'waiting' : 'working', openDialogs: blocking ? 1 : 0 })
    }
  })
  it('T-U-3b.2.12 last answer resumes working', () => expect(reduceAgentLifecycle(reduceAgentLifecycle(working(), dialog('a'), 0), { type: 'dialog-answered', id: 'a' }, 0)).toMatchObject({ state: 'working', openDialogs: 0 }))
  it('T-U-3b.2.13 one answer leaves another dialog waiting', () => {
    const two = reduceAgentLifecycle(reduceAgentLifecycle(working(), dialog('a'), 0), dialog('b'), 0)
    expect(reduceAgentLifecycle(two, { type: 'dialog-answered', id: 'a' }, 0)).toMatchObject({ state: 'waiting', openDialogs: 1 })
  })
  it('T-U-3b.2.23 projects working alone to active', () => {
    for (const state of ['idle', 'working', 'waiting', 'settled', 'aborted', 'failed'] as const) expect(projectActorActivity(state)).toBe(state === 'working' ? 'active' : 'idle')
  })
})

describe('main-process dialog clock and stop', () => {
  it('T-U-3b.2.14 expires at arrival plus timeout without a response', () => {
    vi.useFakeTimers()
    const { controller, client, publish } = setup()
    controller.dispatch({ type: 'prompt-sent' }); controller.dispatch({ ...dialog('a'), title: 'cate-ask-user:' + JSON.stringify({ timeoutSeconds: 1 }) })
    vi.advanceTimersByTime(999); expect(controller.lifecycle.state).toBe('waiting')
    vi.advanceTimersByTime(1); expect(controller.lifecycle.state).toBe('working')
    expect(publish).toHaveBeenCalledWith({ type: 'cate_ui_request_expired', id: 'a' })
    expect(client.writeRaw).not.toHaveBeenCalled()
  })
  it('T-U-3b.2.15 queued second dialog expires while first remains', () => {
    vi.useFakeTimers(); const { controller } = setup()
    controller.dispatch({ type: 'prompt-sent' }); controller.dispatch(dialog('a')); controller.dispatch({ ...dialog('b'), title: 'cate-ask-user:' + JSON.stringify({ timeoutSeconds: 0.5 }) })
    vi.advanceTimersByTime(500)
    expect(controller.lifecycle).toMatchObject({ state: 'waiting', openDialogs: 1 })
    expect(Object.keys(controller.model.dialogs)).toStrictEqual(['a'])
  })
  it.each([['T-U-3b.2.16', 'agent_settled'], ['T-U-3b.2.18', 'disposed']])('%s clears all timers on %s', (_id, type) => {
    vi.useFakeTimers(); const { controller, publish } = setup()
    controller.dispatch({ type: 'prompt-sent' }); controller.dispatch(type === 'agent_settled' ? { ...dialog('a'), title: 'cate-ask-user:' + JSON.stringify({ timeoutSeconds: 1 }) } : dialog('a', 1000)); controller.dispatch({ type })
    expect(controller.lifecycle.openDialogs).toBe(0); expect(vi.getTimerCount()).toBe(0)
    publish.mockClear(); vi.advanceTimersByTime(2000); expect(publish).not.toHaveBeenCalled()
  })
  it('T-U-3b.2.17 stop emits cancellation effects and empties dialogs', () => {
    const two = reduceAgentLifecycle(reduceAgentLifecycle(working(), dialog('a'), 0), dialog('b'), 0)
    const stopped = reduceAgentLifecycle(two, { type: 'stop-requested' }, 0)
    expect(stopped.openDialogs).toBe(0)
    expect(stopped.effects.filter(e => e.type === 'cancel-dialog').map(e => e.id)).toStrictEqual(['a', 'b'])
  })
  it('T-U-3b.2.31 stop clears queue, cancels every dialog, then aborts', async () => {
    const { controller, order, client, publish } = setup()
    controller.dispatch({ type: 'prompt-sent' }); controller.dispatch(dialog('a')); controller.dispatch(dialog('b'))
    await controller.stop()
    expect(order).toStrictEqual(['clear_queue', 'cancel', 'cancel', 'abort'])
    expect(client.writeRaw).toHaveBeenCalledWith({ type: 'extension_ui_response', id: 'a', cancelled: true })
    expect(publish).toHaveBeenCalledWith({ type: 'cate_ui_request_expired', id: 'b' })
  })
  it('T-U-3b.2.32 T-U-3b.2.33 stop returns queued text before an unanswered abort', async () => {
    vi.useFakeTimers(); const { controller, publish } = setup()
    controller.dispatch({ type: 'prompt-sent' })
    expect(await controller.stop()).toStrictEqual({ steering: ['s'], followUp: ['f'] })
    vi.advanceTimersByTime(60000)
    expect(publish.mock.calls.flat().some(e => e.type === 'error')).toBe(false)
  })
  it('T-U-3b.2.37 idle and settled stop clear queue without abort', async () => {
    for (const active of [false, true]) {
      const { controller, client } = setup()
      if (active) { controller.dispatch({ type: 'prompt-sent' }); controller.dispatch({ type: 'agent_settled' }) }
      expect(await controller.stop()).toStrictEqual({ steering: ['s'], followUp: ['f'] })
      expect(client.abort).not.toHaveBeenCalled()
    }
  })
})

describe('extension run completion', () => {
  function turn() {
    const { client, controller } = setup()
    const listeners = new Set<(e: unknown) => void>()
    const c = { ...client, onEvent: (l: (e: unknown) => void) => { listeners.add(l); return () => { listeners.delete(l) } }, onExit: () => () => {}, prompt: vi.fn(async () => {}) }
    const promise = runAgentTurn(c, controller, 'hello')
    const feed = (e: { type: string; [key: string]: unknown }) => { controller.dispatch(e); listeners.forEach(l => l(e)) }
    return { promise, feed }
  }
  it('T-U-3b.2.41 T-U-3b.2.42 waits through two agent_end events and returns the final message', async () => {
    const { promise, feed } = turn(); const done = vi.fn(); promise.then(done)
    feed(event('first')); feed({ type: 'agent_end', willRetry: false }); await Promise.resolve(); expect(done).not.toHaveBeenCalled()
    feed(event('second')); feed({ type: 'agent_end', willRetry: false }); await Promise.resolve(); expect(done).not.toHaveBeenCalled()
    feed({ type: 'agent_settled' }); expect(await promise).toMatchObject({ text: 'second', message: { stopReason: 'second' } })
  })
  it.each([['T-U-3b.2.43', 'error', 'raw error'], ['T-U-3b.2.44', 'aborted', 'aborted']])('%s rejects %s at settle', async (_id, reason, message) => {
    const { promise, feed } = turn(); const rejected = expect(promise).rejects.toThrow(message)
    feed(event(reason, message)); feed({ type: 'agent_settled' }); await rejected
  })
})

it('T-U-3b.2.45 the extension API documents agent_settled completion', async () => {
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(new URL('../../shared/extension-host-api.d.ts', import.meta.url), 'utf8')
  expect(source).toContain("resolves on the agent's terminal `agent_settled`")
  expect(source).not.toContain('agent_end')
})

it('T-U-3b.2.08 Stop intent survives settle during clear_queue without aborting a later run', async () => {
  for (const reason of ['stop', 'error']) {
    let release!: (value: { steering: string[]; followUp: string[] }) => void
    const client = { clearQueue: () => new Promise<{ steering: string[]; followUp: string[] }>(resolve => { release = resolve }), writeRaw: vi.fn(), abort: vi.fn(async () => {}) }
    const controller = new AgentLifecycleController(client, { publish: vi.fn() })
    controller.dispatch({ type: 'prompt-sent' }); controller.dispatch(dialog('a'))
    const stopping = controller.stop()
    // Queue response is pending: no dialog cancellation may have been sent yet.
    expect(client.writeRaw).not.toHaveBeenCalled()
    controller.dispatch(event(reason, 'provider error')); controller.dispatch({ type: 'agent_settled' })
    expect(controller.lifecycle).toMatchObject({ state: 'aborted', errorMessage: 'provider error' })
    controller.dispatch({ type: 'prompt-sent' }); controller.dispatch(dialog('new-run'))
    release({ steering: ['s'], followUp: [] }); await stopping
    expect(controller.lifecycle).toStrictEqual({ state: 'waiting', openDialogs: 1 })
    expect(client.abort).not.toHaveBeenCalled(); expect(client.writeRaw).not.toHaveBeenCalled()
  }
})

 it('T-U-4.1.45 agentLifecycle sets expiresAt only when the dialog carries a timeout; no-timeout dialog never expires', () => {
   vi.useFakeTimers()
   const { controller } = setup()
   controller.dispatch({ type: 'prompt-sent' })
   controller.dispatch(dialog('forever'))
   expect(controller.model.dialogs.forever.expiresAt).toBeUndefined()
   vi.advanceTimersByTime(86400000)
   expect(controller.lifecycle).toStrictEqual({ state: 'waiting', openDialogs: 1 })
   controller.dispatch({ ...dialog('explicit'), title: 'cate-ask-user:' + JSON.stringify({ timeoutSeconds: 2 }) })
   expect(controller.model.dialogs.explicit.expiresAt).toBe(Date.now() + 2000)
   controller.dispose()
 })

describe('REQ-013 an agent whose server connection closed', () => {
  const dropped = { type: 'process-exited', message: 'The agent stopped because the connection to me@build-box dropped.', failure: agentFailure('connectionDropped', { server: 'me@build-box' }), reason: 'connectionClosed', place: { server: 'me@build-box' } }
  it('T-U-23.1.28 a working agent fails with the connection code and names the server; an idle one shows nothing new', () => {
    const { controller, publish } = setup()
    controller.dispatch({ type: 'prompt-sent' })
    for (const question of [undefined, dialog('q')]) {
      // Working, and waiting on a question: both stopped.
      const run = new AgentLifecycleController(setup().client, { publish: vi.fn() })
      run.dispatch({ type: 'prompt-sent' })
      if (question) run.dispatch(question)
      run.dispatch(dropped)
      expect(run.lifecycle).toStrictEqual({
        state: 'failed', openDialogs: 0,
        errorMessage: 'The agent stopped because the connection to me@build-box dropped.',
        errorCode: 'connectionDropped', errorRef: { key: 'agent:errors.connectionDropped', params: { server: 'me@build-box' } },
        errorPlace: { server: 'me@build-box' },
      })
    }
    controller.dispatch(dropped)
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'cate_agent_state', state: 'failed', errorCode: 'connectionDropped' }))
    expect(agentErrorCode(failureOf({ code: controller.lifecycle.errorCode, messageRef: controller.lifecycle.errorRef }))).toBe('connectionDropped')

    // Idle (never ran, or finished its run): the end changes nothing and publishes nothing.
    for (const idle of [createAgentLifecycle(), reduceAgentLifecycle(reduceAgentLifecycle(working(), event('stop'), 0), { type: 'agent_settled' }, 0)]) {
      const after = reduceAgentLifecycle(idle, dropped, 0)
      expect(after.state).toBe(idle.state)
      expect(after.errorCode).toBeUndefined()
      expect(after.errorMessage).toBe(idle.errorMessage)
    }
    const quiet = setup()
    quiet.controller.dispatch(dropped)
    expect(quiet.publish).not.toHaveBeenCalled()
    // A local process exit (no reason) still fails as before (REQ-013 AC5).
    expect(reduceAgentLifecycle(createAgentLifecycle(), { type: 'process-exited', message: 'Agent process exited (code 1).' }, 0).state).toBe('failed')
  })
})
