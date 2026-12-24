import { describe, expect, it } from 'vitest'
import { createActorActivity } from './actorActivity'

describe('Phase 2.3 actor activity signal', () => {
  it('AUX-2.3.09 distinguishes an absent signal from armed active and idle states', () => {
    const activity = createActorActivity()
    expect(activity.signal('agent:a')).toBeUndefined()
    activity.arm('agent:a', 'active')
    expect(activity.signal('agent:a')).toBe('active')
    activity.arm('agent:a', 'idle')
    expect(activity.signal('agent:a')).toBe('idle')
  })

  it('AUX-2.3.10 clears an armed signal when its actor session ends', () => {
    const activity = createActorActivity()
    activity.arm('agent:a', 'active')
    activity.clear('agent:a')
    expect(activity.signal('agent:a')).toBeUndefined()
  })
})
