import { describe, expect, it } from 'vitest'
import { englishText, messageText } from '../../shared/i18n'
import { MessageError, refOf } from '../../shared/i18n/messageError'
import {
  AccessDeniedError,
  fromWireError,
  isAccessDenied,
  isRuntimeDisposed,
  isRuntimeNotRegistered,
  runtimeDisposed,
  runtimeNotRegistered,
  toWireError,
  wireErrors,
} from './runtimeErrors'
import { RuntimeRpcClient } from './rpcClient'
import { RuntimeManager } from './runtimeManager'
import { assertAbsoluteRuntimePath, ABSOLUTE_RUNTIME_PATH } from '../../shared/runtimeLocator'

describe('coded runtime errors', () => {
  it('keeps the English text and adds a code for control flow', () => {
    const missing = runtimeNotRegistered('srv_1')
    expect(missing.message).toBe('No runtime registered for id "srv_1"')
    expect(isRuntimeNotRegistered(missing)).toBe(true)
    expect(isRuntimeNotRegistered(new Error(missing.message))).toBe(false)

    const disposed = runtimeDisposed()
    expect(disposed.message).toBe('Runtime disposed')
    expect(isRuntimeDisposed(disposed)).toBe(true)
    expect(isRuntimeDisposed(new Error('Runtime disposed'))).toBe(false)
  })

  it('RuntimeManager.resolve throws the coded error', () => {
    const manager = new RuntimeManager()
    let thrown: unknown
    try { manager.resolve('srv_9') } catch (error) { thrown = error }
    expect(isRuntimeNotRegistered(thrown)).toBe(true)
    expect((thrown as Error).message).toBe('No runtime registered for id "srv_9"')
  })

  it('a disposed client rejects in-flight requests with the reason it was given', async () => {
    const client = new RuntimeRpcClient(() => {})
    const pending = client.call('ping')
    client.dispose(runtimeDisposed)
    const error = await pending.catch((e: unknown) => e)
    expect(isRuntimeDisposed(error)).toBe(true)
    expect((error as Error).message).toBe('Runtime disposed')
    const late = await client.call('ping').catch((e: unknown) => e)
    expect((late as Error).message).toBe('Runtime connection is closed')
  })

  it('the absolute-path error is the connect form\'s own message', () => {
    let thrown: unknown
    try { assertAbsoluteRuntimePath('relative/path') } catch (error) { thrown = error }
    expect((thrown as MessageError).code).toBe(ABSOLUTE_RUNTIME_PATH)
    expect((thrown as Error).message).toBe('Remote workspace path must be an absolute POSIX path starting with "/"')
    expect(refOf(thrown)).toStrictEqual({ key: 'common:remoteConnect.pathError' })
  })
})

describe('first-party errors across the daemon RPC', () => {
  it('a message ref and code survive the one-string error', () => {
    const denied = new AccessDeniedError({ key: 'workspace:files.errors.outside', params: { path: '/etc/passwd' } })
    const english = denied.message
    expect(english).toBe('Access denied: path "/etc/passwd" is outside allowed directories')

    const wire = toWireError(denied).message
    const arrived = fromWireError(wire)
    expect(arrived.message).toBe(english)
    expect(isAccessDenied(arrived)).toBe(true)
    expect(refOf(arrived)).toStrictEqual({ key: 'workspace:files.errors.outside', params: { path: '/etc/passwd' } })
    expect(messageText(refOf(arrived)!)).toBe(english)
    // Encoding twice changes nothing.
    expect(toWireError(denied).message).toBe(wire)
  })

  it('third-party text crosses unchanged', () => {
    const raw = new Error("ENOENT: no such file or directory, open '/x'")
    expect(toWireError(raw).message).toBe("ENOENT: no such file or directory, open '/x'")
    const arrived = fromWireError(raw.message)
    expect(arrived.message).toBe(raw.message)
    expect((arrived as NodeJS.ErrnoException).code).toBe('ENOENT')
    expect(refOf(arrived)).toBeUndefined()
  })

  it('preserves filesystem error codes across the wire', () => {
    const raw = Object.assign(new Error("ENOENT: missing '/x'"), { code: 'ENOENT' })
    const arrived = fromWireError(toWireError(raw).message)
    expect(arrived.message).toBe("ENOENT: missing '/x'")
    expect((arrived as NodeJS.ErrnoException).code).toBe('ENOENT')
  })

  it('wireErrors encodes sync throws and rejections, and leaves results alone', async () => {
    const ref = { key: 'workspace:git.errors.gitMissing' } as const
    const host = wireErrors({
      ok: async () => 1,
      rejects: async () => { throw new MessageError(ref, 'git-missing') },
      throws: (): string => { throw new MessageError(ref, 'git-missing') },
    })
    await expect(host.ok()).resolves.toBe(1)
    const rejected = fromWireError(((await host.rejects().catch((e: unknown) => e)) as Error).message)
    expect(rejected.message).toBe(englishText(ref))
    expect((rejected as MessageError).code).toBe('git-missing')
    let thrown: unknown
    try { host.throws() } catch (error) { thrown = error }
    expect(refOf(fromWireError((thrown as Error).message))).toStrictEqual(ref)
  })
})
