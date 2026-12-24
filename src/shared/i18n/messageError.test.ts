import { describe, expect, it } from 'vitest'
import { createI18n } from './index'
import { MessageError, refOf, shownText, tagErrors, untaggedError, untaggedText } from './messageError'

describe('messages on thrown errors', () => {
  const ref = { key: 'common:windowTitle.workspace', params: { name: 'Notes ⟫ & "x"' } } as const

  it('keeps English as the message and the ref beside it', () => {
    const error = new MessageError(ref, 'sample')
    expect(error.message).toBe(createI18n(false).t(ref.key, ref.params))
    expect(refOf(error)).toStrictEqual(ref)
    expect(error.code).toBe('sample')
    expect(String(error)).toBe(`Error: ${error.message}`)
  })

  it('tags the message at the handler and the renderer gets the same English back', async () => {
    const english = new MessageError(ref).message
    const thrown = await tagErrors(async () => { throw new MessageError(ref) })().catch((error: Error) => error)
    const wire = `Error invoking remote method 'x': Error: ${(thrown as Error).message}`
    expect(wire).not.toBe(`Error invoking remote method 'x': Error: ${english}`)
    expect(shownText(wire)).toBe(`Error invoking remote method 'x': Error: ${english}`)
    expect(untaggedText(wire)).toBe(`Error invoking remote method 'x': Error: ${english}`)
  })

  it('leaves untagged text and errors without a ref alone', async () => {
    expect(shownText('plain failure')).toBe('plain failure')
    const thrown = await tagErrors(() => { throw new Error('plain') })().catch((error: Error) => error)
    expect((thrown as Error).message).toBe('plain')
  })

  it('a logged rejection reads as it did before its channel was tagged', async () => {
    const english = new MessageError(ref).message
    const thrown = await tagErrors(async () => { throw new MessageError(ref) })().catch((error: Error) => error)
    const wire = new TypeError(`Error invoking remote method 'x': Error: ${(thrown as Error).message}`)
    const logged = untaggedError(wire) as Error
    expect(logged.message).toBe(`Error invoking remote method 'x': Error: ${english}`)
    expect(logged.name).toBe('TypeError')
    expect(logged.stack).toBe(wire.stack!.replace(wire.message, logged.message))
    expect(untaggedError(wire.message)).toBe(logged.message)
    const plain = new Error('plain')
    expect(untaggedError(plain)).toBe(plain)
    expect(untaggedError(undefined)).toBeUndefined()
  })

  it('drops a tag it cannot read', () => {
    expect(shownText('Something ⟪msg:%7Bnope⟫')).toBe('Something')
  })
})
