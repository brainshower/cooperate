import { beforeEach, expect, test } from 'vitest'
import { handleCodingEvent, useCodingStore } from './codingStore'

beforeEach(() => { useCodingStore.setState({ panels: {} }); useCodingStore.getState().init('chat') })

test('updates the registered row by ID, preserves clean text, and ignores late acknowledgements', () => {
  const id = useCodingStore.getState().appendUser('chat', 'Cate, not Kate', 'sending')
  useCodingStore.getState().appendUser('chat', 'Cate, not Kate', 'sending')
  for (const status of ['queued', 'delivered', 'queued', 'failed']) {
    handleCodingEvent('chat', { type: 'cate_steering_delivery', messageId: id, status })
  }
  expect(useCodingStore.getState().panels.chat.messages).toMatchObject([
    { id, text: 'Cate, not Kate', delivery: 'delivered' },
    { text: 'Cate, not Kate', delivery: 'sending' },
  ])
})

test.each(['cancelled', 'failed'])('keeps %s terminal and ignores unrelated events', status => {
  const id = useCodingStore.getState().appendUser('chat', 'correction', 'sending')
  for (const next of [status, 'queued', 'delivered', 'unknown']) {
    handleCodingEvent('chat', { type: 'cate_steering_delivery', messageId: id, status: next })
  }
  handleCodingEvent('chat', { type: 'cate_steering_delivery', messageId: 'missing', status: 'delivered' })
  expect(useCodingStore.getState().panels.chat.messages).toMatchObject([{ id, delivery: status }])
})

test('keeps ordinary prompts and reloaded history free of delivery metadata', () => {
  const id = useCodingStore.getState().appendUser('chat', 'ordinary')
  handleCodingEvent('chat', { type: 'cate_steering_delivery', messageId: id, status: 'delivered' })
  expect(useCodingStore.getState().panels.chat.messages[0]).not.toHaveProperty('delivery')
  useCodingStore.getState().loadMessages('chat', [{ type: 'user', id: 'saved', text: 'correction' }])
  expect(useCodingStore.getState().panels.chat.messages).toStrictEqual([{ type: 'user', id: 'saved', text: 'correction' }])
})
