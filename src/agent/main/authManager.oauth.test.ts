import { beforeEach, describe, expect, it, vi } from 'vitest'

type Interaction = {
  signal: AbortSignal
  notify: (event: Record<string, unknown>) => void
  prompt: (prompt: Record<string, unknown>) => Promise<string>
}

const h = vi.hoisted(() => ({
  login: vi.fn(),
  data: {} as Record<string, unknown>,
  openExternal: vi.fn(async () => {}),
}))

vi.mock('electron', () => ({ shell: { openExternal: h.openExternal } }))
vi.mock('./codingDir', () => ({ sharedAuthPath: () => '/virtual/auth.json' }))
vi.mock('./customModels', () => ({ readCustomOpenAIProviders: vi.fn(async () => []) }))
vi.mock('./codingConfigLock', () => ({
  readCodingConfigFile: vi.fn(async () => ({ ...h.data })),
  updateCodingConfigFile: vi.fn(async (_path: string, update: (current: Record<string, unknown>) => Record<string, unknown>) => {
    h.data = update({ ...h.data })
  }),
}))
vi.mock('@earendil-works/pi-ai/compat', () => ({ findEnvKeys: vi.fn(), getEnvApiKey: vi.fn() }))
vi.mock('@earendil-works/pi-ai/providers/all', () => ({
  builtinProviders: () => [{
    id: 'anthropic',
    auth: { oauth: { name: 'Anthropic', login: h.login, refresh: vi.fn(), toAuth: vi.fn() } },
  }],
  getBuiltinModels: vi.fn(() => []),
  getBuiltinProviders: vi.fn(() => []),
}))

const { AuthManager } = await import('./authManager')

function sender() {
  const events: Array<Record<string, unknown>> = []
  return {
    events,
    webContents: {
      isDestroyed: () => false,
      send: (_channel: string, _providerId: string, event: Record<string, unknown>) => events.push(event),
    },
  }
}

async function waitForEvent(events: Array<Record<string, unknown>>, index: number): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 20 && !events[index]; attempt++) await Promise.resolve()
  const event = events[index]
  if (!event) throw new Error(`OAuth event ${index} was not sent`)
  return event
}

beforeEach(() => {
  h.data = {}
  h.login.mockReset()
  h.openExternal.mockClear()
})

describe('AuthManager OAuth interaction', () => {
  it('T-U-3b.1.10 / T-U-3b.1.11 / T-U-3b.1.12 maps every notification and opens authentication URLs', async () => {
    h.login.mockImplementation(async (interaction: Interaction) => {
      interaction.notify({ type: 'auth_url', url: 'https://auth.example', instructions: 'Sign in' })
      interaction.notify({ type: 'device_code', userCode: 'ABCD', verificationUri: 'https://device.example', intervalSeconds: 5, expiresInSeconds: 600 })
      interaction.notify({ type: 'progress', message: 'Waiting' })
      interaction.notify({ type: 'info', message: 'Almost there' })
      return { type: 'oauth', access: 'access', refresh: 'refresh', expires: 4102444800000 }
    })
    const target = sender()

    await new AuthManager().startOAuth('anthropic', target.webContents as never)

    expect(target.events).toStrictEqual([
      { type: 'auth', url: 'https://auth.example', instructions: 'Sign in' },
      { type: 'deviceCode', userCode: 'ABCD', verificationUri: 'https://device.example', intervalSeconds: 5, expiresInSeconds: 600 },
      { type: 'progress', message: 'Waiting' },
      { type: 'progress', message: 'Almost there' },
      { type: 'done' },
    ])
    expect(h.openExternal).toHaveBeenNthCalledWith(1, 'https://auth.example')
    expect(h.openExternal).toHaveBeenNthCalledWith(2, 'https://device.example')
  })

  it('T-U-3b.1.13 maps every prompt kind and resolves each through prompt replies', async () => {
    h.login.mockImplementation(async (interaction: Interaction) => {
      const values = []
      values.push(await interaction.prompt({ type: 'text', message: 'Account', placeholder: 'email' }))
      values.push(await interaction.prompt({ type: 'secret', message: 'Token' }))
      values.push(await interaction.prompt({ type: 'select', message: 'Team', options: [{ id: 'a', label: 'A', description: 'First' }] }))
      values.push(await interaction.prompt({ type: 'manual_code', message: 'Paste code' }))
      expect(values).toStrictEqual(['alice', 'secret', 'a', 'code'])
      return { type: 'oauth', access: 'access', refresh: 'refresh', expires: 4102444800000 }
    })
    const manager = new AuthManager()
    const target = sender()
    const flow = manager.startOAuth('anthropic', target.webContents as never)

    const replies = ['alice', 'secret', 'a', 'code']
    for (let index = 0; index < replies.length; index++) {
      const event = await waitForEvent(target.events, index)
      manager.handlePromptReply(event.promptId as string, replies[index])
    }
    await flow

    expect(target.events.slice(0, 4).map((event) => event.type)).toStrictEqual(['prompt', 'prompt', 'select', 'manualCode'])
    expect(target.events[0]).not.toHaveProperty('allowEmpty')
    expect(target.events[2]).toMatchObject({ options: [{ id: 'a', label: 'A', description: 'First' }] })
  })

  it('registers a prompt before sending it to the renderer', async () => {
    h.login.mockImplementation(async (interaction: Interaction) => {
      expect(await interaction.prompt({ type: 'text', message: 'Account' })).toBe('instant')
      return { type: 'oauth', access: 'access', refresh: 'refresh', expires: 4102444800000 }
    })
    const manager = new AuthManager()
    const events: Array<Record<string, unknown>> = []
    const webContents = {
      isDestroyed: () => false,
      send: (_channel: string, _providerId: string, event: Record<string, unknown>) => {
        events.push(event)
        if (event.type === 'prompt') manager.handlePromptReply(event.promptId as string, 'instant')
      },
    }

    await manager.startOAuth('anthropic', webContents as never)

    expect(events.map((event) => event.type)).toStrictEqual(['prompt', 'done'])
  })

  it('T-U-3b.1.14 / T-U-3b.1.15 aborts the login signal and rejects a pending prompt on cancel', async () => {
    let interactionSignal: AbortSignal | undefined
    const promptController = new AbortController()
    h.login.mockImplementation(async (interaction: Interaction) => {
      interactionSignal = interaction.signal
      await interaction.prompt({ type: 'text', message: 'Account', signal: promptController.signal })
      throw new Error('unreachable')
    })
    const manager = new AuthManager()
    const target = sender()
    const flow = manager.startOAuth('anthropic', target.webContents as never)
    await waitForEvent(target.events, 0)

    manager.cancelOAuth('anthropic')

    await expect(flow).rejects.toThrow('OAuth flow cancelled')
    // The window gets the resource beside the same English.
    expect(target.events.at(-1)).toStrictEqual({ type: 'error', message: 'OAuth flow cancelled', messageRef: { key: 'agent:providers.oauth.cancelled' } })
    expect((manager as unknown as { activeFlows: Map<string, unknown> }).activeFlows.size).toBe(0)
    expect(interactionSignal?.aborted).toBe(true)
    expect(promptController.signal.aborted).toBe(false)
  })

  it('keeps a replacement flow active when the cancelled flow finishes later', async () => {
    const signals: AbortSignal[] = []
    let firstCleanupFinished = false
    h.login.mockImplementation(async (interaction: Interaction) => {
      signals.push(interaction.signal)
      const isFirst = signals.length === 1
      await new Promise<void>((resolve, reject) => {
        interaction.signal.addEventListener('abort', () => setTimeout(() => {
          if (isFirst) firstCleanupFinished = true
          reject(interaction.signal.reason)
        }, isFirst ? 80 : 0), { once: true })
      })
      throw new Error('unreachable')
    })
    const manager = new AuthManager()
    const target = sender()
    const first = manager.startOAuth('anthropic', target.webContents as never).catch(() => {})
    await Promise.resolve()
    const second = manager.startOAuth('anthropic', target.webContents as never)
    while (signals.length < 2) await new Promise((resolve) => setTimeout(resolve, 5))
    expect(firstCleanupFinished).toBe(true)
    await first

    manager.cancelOAuth('anthropic')

    await expect(second).rejects.toThrow('OAuth flow cancelled')
    expect(signals[1].aborted).toBe(true)
  })

  it('starts only the latest of two replacements queued during cleanup', async () => {
    let releaseFirst!: () => void
    const firstCleanupGate = new Promise<void>((resolve) => { releaseFirst = resolve })
    const signals: AbortSignal[] = []
    h.login.mockImplementation(async (interaction: Interaction) => {
      signals.push(interaction.signal)
      if (signals.length === 1) {
        await new Promise<void>((resolve) => interaction.signal.addEventListener('abort', () => resolve(), { once: true }))
        await firstCleanupGate
        throw interaction.signal.reason
      }
      await new Promise<void>((_resolve, reject) => {
        interaction.signal.addEventListener('abort', () => reject(interaction.signal.reason), { once: true })
      })
      throw new Error('unreachable')
    })
    const manager = new AuthManager()
    const target = sender()
    const first = manager.startOAuth('anthropic', target.webContents as never)
    while (h.login.mock.calls.length < 1) await Promise.resolve()
    const second = manager.startOAuth('anthropic', target.webContents as never)
    const secondResult = expect(second).rejects.toThrow('OAuth flow replaced')
    const third = manager.startOAuth('anthropic', target.webContents as never)
    const firstResult = expect(first).rejects.toThrow('OAuth flow replaced')

    releaseFirst()
    await Promise.all([firstResult, secondResult])
    while (h.login.mock.calls.length < 2) await Promise.resolve()

    expect(h.login).toHaveBeenCalledTimes(2)
    expect(signals).toHaveLength(2)
    manager.cancelOAuth('anthropic')
    await expect(third).rejects.toThrow('OAuth flow cancelled')
  })

  it('does not start a replacement cancelled while predecessor cleanup is pending', async () => {
    let releaseFirst!: () => void
    const firstCleanupGate = new Promise<void>((resolve) => { releaseFirst = resolve })
    h.login.mockImplementation(async (interaction: Interaction) => {
      await new Promise<void>((resolve) => interaction.signal.addEventListener('abort', () => resolve(), { once: true }))
      await firstCleanupGate
      throw interaction.signal.reason
    })
    const manager = new AuthManager()
    const target = sender()
    const first = manager.startOAuth('anthropic', target.webContents as never)
    while (h.login.mock.calls.length < 1) await Promise.resolve()
    const replacement = manager.startOAuth('anthropic', target.webContents as never)
    const firstResult = expect(first).rejects.toThrow('OAuth flow replaced')
    const replacementResult = expect(replacement).rejects.toThrow('OAuth flow cancelled')

    manager.cancelOAuth('anthropic')
    releaseFirst()
    await Promise.all([firstResult, replacementResult])

    expect(h.login).toHaveBeenCalledTimes(1)
  })

  it('does not persist credentials returned after cancellation', async () => {
    h.login.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      return { type: 'oauth', access: 'late', refresh: 'late', expires: 4102444800000 }
    })
    const manager = new AuthManager()
    const target = sender()
    const flow = manager.startOAuth('anthropic', target.webContents as never)
    await Promise.resolve()

    manager.cancelOAuth('anthropic')

    await expect(flow).rejects.toThrow('OAuth flow cancelled')
    expect(h.data).toStrictEqual({})
    expect(target.events.some((event) => event.type === 'done')).toBe(false)
  })
})

describe('Anthropic key to subscription switch', () => {
  const savedKey = { type: 'api_key', key: 'sk-ant-test-canary-key' }

  it('phase17 T-I-121 keeps the key until the sign-in is done, and keeps it on error or cancel',
    async () => {
      // Sign-in finishes: the key is still saved while the browser step is open,
      // and the subscription replaces it only once `done` is sent.
      h.data = { anthropic: { ...savedKey } }
      let finishLogin!: () => void
      h.login.mockImplementation(async (interaction: Interaction) => {
        interaction.notify({ type: 'auth_url', url: 'https://auth.example' })
        await new Promise<void>(resolve => { finishLogin = resolve })
        return { type: 'oauth', access: 'access', refresh: 'refresh', expires: 4102444800000 }
      })
      const manager = new AuthManager()
      const signedIn = sender()
      const flow = manager.startOAuth('anthropic', signedIn.webContents as never)
      await waitForEvent(signedIn.events, 0)
      expect(h.data.anthropic).toStrictEqual(savedKey)
      expect(signedIn.events.some(event => event.type === 'done')).toBe(false)
      finishLogin()
      await flow
      expect(signedIn.events.at(-1)).toStrictEqual({ type: 'done' })
      expect(h.data.anthropic).toMatchObject({ type: 'oauth', access: 'access' })

      // Sign-in fails: the error is sent and the key stays.
      h.data = { anthropic: { ...savedKey } }
      h.login.mockReset().mockRejectedValue(new Error('Sign-in timed out'))
      const failed = sender()
      await expect(manager.startOAuth('anthropic', failed.webContents as never))
        .rejects.toThrow('Sign-in timed out')
      expect(failed.events.at(-1)).toMatchObject({ type: 'error' })
      expect(h.data.anthropic).toStrictEqual(savedKey)

      // Sign-in cancelled: the key stays.
      h.login.mockReset().mockImplementation((interaction: Interaction) => new Promise((_, reject) => {
        interaction.signal.addEventListener('abort', () => reject(interaction.signal.reason))
      }))
      const cancelled = sender()
      const pending = manager.startOAuth('anthropic', cancelled.webContents as never)
      while (h.login.mock.calls.length < 1) await Promise.resolve()
      manager.cancelOAuth('anthropic')
      await expect(pending).rejects.toThrow('OAuth flow cancelled')
      expect(cancelled.events.some(event => event.type === 'done')).toBe(false)
      expect(h.data.anthropic).toStrictEqual(savedKey)
    })
})
