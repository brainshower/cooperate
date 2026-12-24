import { describe, expect, it } from 'vitest'
import { attachedChatSize } from './attachedChatSize'

describe('Attached Chat sizing', () => {
  it('starts at one third with enough room and honors a saved split', () => {
    expect(attachedChatSize(1200).width).toBe(400)
    expect(attachedChatSize(1200, 0.4).width).toBe(480)
  })

  it('keeps space for both panes and scales their minimums on narrow windows', () => {
    expect(attachedChatSize(600).width).toBe(280)
    expect(attachedChatSize(600, 0.9).width).toBe(400)
    expect(attachedChatSize(240)).toStrictEqual({ min: 140, max: 140, width: 140 })
  })
})
