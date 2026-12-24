import { expect, vi, test } from 'vitest'
import { encodePromptedText, type ContextEnvelope } from '../../shared/contextCapture'
import { VoiceSelectionDelivery, voiceSelection } from './voiceSelection'

const capture: ContextEnvelope = {
  capturedAt: '2026-12-04T15:00:00Z',
  path: [
    { kind: 'workspace', id: 'ws', label: 'Workspace' },
    { kind: 'board', id: 'brd_abcdef', label: 'Board' },
    { kind: 'card', id: 'crd_abcdef', label: 'Card' },
  ],
  rendering: { windowId: 1, panel: { id: 'board-panel', type: 'kanban' }, location: null },
}

const message = (text: string) => ({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text }] } })
const sent = vi.fn(async () => {})

test('authorizes only a delivered selection in its workspace and session, until the next message or settle', async () => {
  const delivery = new VoiceSelectionDelivery('ws', 'voice')
  const text = encodePromptedText('Edit this', [capture])
  await delivery.send(text, [capture], sent)
  expect(voiceSelection('ws', 'voice')).toBeUndefined()
  delivery.onEvent(message(text))

  const selection = voiceSelection('ws', 'voice')!
  expect(selection.board('brd_abcdef', 'crd_abcdef')).toBe(true)
  expect(selection.board('brd_abcdef', 'crd_others')).toBe(false)
  expect(selection.board('brd_abcdef')).toBe(false)
  expect(selection.panel('board-panel', 'kanban')).toBe(true)
  expect(selection.panel('board-panel', 'browser')).toBe(false)
  expect(voiceSelection('other', 'voice')).toBeUndefined()
  expect(voiceSelection('ws', 'typed')).toBeUndefined()

  // A later input may carry a textual copy of the block. Only structured
  // attachments authorize, and the queued message does not revoke access early.
  await delivery.send(text, undefined, sent)
  expect(selection.board('brd_abcdef', 'crd_abcdef')).toBe(true)
  delivery.onEvent(message(text))
  expect(voiceSelection('ws', 'voice')).toBeUndefined()
  expect(selection.board('brd_abcdef', 'crd_abcdef')).toBe(false)

  await delivery.send(text, [capture], sent)
  delivery.onEvent(message(text))
  delivery.onEvent({ type: 'agent_settled' })
  expect(voiceSelection('ws', 'voice')).toBeUndefined()
})

test('drops a failed send, a cancelled queue, and attachments absent from the sent message', async () => {
  const delivery = new VoiceSelectionDelivery('ws', 'voice')
  const text = encodePromptedText('Edit this', [capture])
  await expect(delivery.send(text, [capture], async () => { throw new Error('send failed') })).rejects.toThrow()
  delivery.onEvent(message(text))
  expect(voiceSelection('ws', 'voice')).toBeUndefined()

  await delivery.send(text, [capture], sent)
  await delivery.stop(async () => delivery.onEvent(message(text)))
  delivery.onEvent(message(text))
  expect(voiceSelection('ws', 'voice')).toBeUndefined()

  await delivery.send('Edit this', [capture], sent)
  delivery.onEvent(message('Edit this'))
  expect(voiceSelection('ws', 'voice')).toBeUndefined()
})
