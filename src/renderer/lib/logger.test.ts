import { describe, expect, it } from 'vitest'
import { stripMessageTags } from './logger'
import { MessageError, tagErrors } from '../../shared/i18n/messageError'

describe('renderer logger', () => {
  it('logs a tagged IPC rejection as its plain English', async () => {
    const rejection = await tagErrors(() => { throw new MessageError({ key: 'common:remoteConnect.pathError' }) })().catch((error: unknown) => error as Error)
    expect(rejection.message).toContain('⟪msg:')
    const english = rejection.message.slice(0, rejection.message.indexOf(' ⟪msg:'))

    const [label, error, text, other] = stripMessageTags({ data: ['Git log error:', rejection, rejection.message, 42] }).data

    expect(label).toBe('Git log error:')
    expect((error as Error).message).toBe(english)
    expect(text).toBe(english)
    expect(other).toBe(42)
  })
})
