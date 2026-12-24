import { describe, expect, it } from 'vitest'
import { chatRowTone, rollUpChatTone } from './chatRowStatus'

describe('chat row status', () => {
  it('maps each agent state to the dot the row shows', () => {
    expect(chatRowTone('working')).toBe('working')
    expect(chatRowTone('waiting-on-sub-agents')).toBe('working')
    expect(chatRowTone('needs-input')).toBe('needs-you')
    expect(chatRowTone('waiting-on-user')).toBeNull() // a dismissed question: quiet
    expect(chatRowTone('failed')).toBe('failed')
    expect(chatRowTone('idle')).toBeNull()
    expect(chatRowTone('closed')).toBeNull()
    expect(chatRowTone(undefined)).toBeNull()
  })

  it('rolls up workers by urgency: needs you, then failed, then working', () => {
    expect(rollUpChatTone(['idle', 'working', 'failed', 'needs-input'])).toBe('needs-you')
    expect(rollUpChatTone(['working', 'failed'])).toBe('failed')
    expect(rollUpChatTone(['idle', 'waiting-on-sub-agents'])).toBe('working')
    expect(rollUpChatTone(['idle', 'closed', undefined])).toBeNull()
    expect(rollUpChatTone([])).toBeNull()
  })
})
