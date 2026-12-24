import { SKILLS_CATALOG_ENABLED } from '../../shared/skillsCatalogSwitch'
import { paidModelLabel } from '../../shared/modelPaymentLabel'
import { i18n, type AppKey } from '../../shared/i18n'
import { settingsAnchorMatches } from './SettingsSearchContext'
import { useSettingsSearch } from './SettingsSearchContext'
import { useUIStore } from '../stores/uiStore'
import { connectionStatus } from '../../shared/connectionStatus'
import { ConnectionsSummary } from './connections/ConnectionsSummary'
import { ConnectionRow, ConnectionLine, ConnectionStatus, ServerRows } from './connections/ConnectionRow'
import { CaretDown } from '@phosphor-icons/react'
import { AnthropicConnection } from './AnthropicConnection'
import { useCallback, useEffect, useState } from 'react'
import type { AuthProviderDescriptor, AuthProviderStatus } from '../../shared/types'
import { speechChainReady, type HostedSpeechServiceId, type SpeechKeyStatus } from '../../shared/voice'
import { joinedList, speechSlotName } from './SpeechChain'
import { useT } from '../i18n'
import { useHostWindow } from '../lib/hostWindow'
import { useSettingsStore } from '../stores/settingsStore'
import { SecondaryButton } from './SettingsComponents'
import { ConnectionKeyRow } from './ConnectionKeyRow'
import { ConnectionSignInRow } from './ConnectionSignInRow'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { CustomEndpointSettings } from './CustomEndpointSettings'

const FIRST_PROVIDERS = ['groq', 'google', 'openrouter', 'xai', 'mistral', 'deepseek']
export function ConnectionsSettings() {
  const t = useT()
  const searchState = useSettingsSearch()
  const { query } = searchState
  const targetAnchor = useUIStore((state) => state.settingsTarget?.anchor)
  const { doc } = useHostWindow()
  const settings = useSettingsStore()
  const [loaded, setLoaded] = useState(false)
  const [providers, setProviders] = useState<AuthProviderDescriptor[]>([])
  const [statuses, setStatuses] = useState<AuthProviderStatus[]>([])
  const [keys, setKeys] = useState<SpeechKeyStatus>({ deepgram: 'missing', groq: 'missing' })
  const [token, setToken] = useState(false)
  const [customNames, setCustomNames] = useState<Record<string, string>>({})
  const [health, setHealth] = useState<Record<string, 'ok' | 'needsAttention' | 'unreachable'>>({})
  const [showAll, setShowAll] = useState(false)
  const [confirm, setConfirm] = useState<{
    title: string
    body: string
    action: () => Promise<void>
    cancel: () => void
    label: string
  }>()
  const refresh = useCallback(async () => {
    const [catalog, statuses, keys, github] = await Promise.all([
      window.electronAPI.authListProviders(),
      window.electronAPI.authStatus(),
      window.electronAPI.voiceKeyStatus(),
      window.electronAPI.skillsGetToken(),
    ])
    const [health, customs] = await Promise.all([
      window.electronAPI.keyHealthStatus(),
      window.electronAPI.agentCustomModelsGet(),
    ])
    setCustomNames(Object.fromEntries(customs.map((provider) => [provider.id, provider.name])))
    setHealth(health)
    setProviders(catalog)
    setStatuses(statuses)
    setKeys(keys)
    setToken(github.hasToken)
    setLoaded(true)
  }, [])
  // Each opening reads the speech servers' model lists fresh in the main process (shared with
  // Voice's), so the AI models counts and the Voice group's model servers are current. Not in
  // `refresh`: a changed list broadcasts the voice status, which runs `refresh` again.
  useEffect(() => {
    void window.electronAPI.voiceSpeechModelsRefresh?.()
  }, [])
  useEffect(() => {
    void refresh()
    const a = window.electronAPI.onAuthChanged(() => void refresh())
    const b = window.electronAPI.onVoiceKeyStatusChanged(() => void refresh())
    return () => {
      a()
      b()
    }
  }, [refresh])
  const scroll = (anchor: string) => {
    const node = doc.querySelector<HTMLElement>(
      `[data-anchor="${anchor}"], [data-endpoint-id="${anchor}"]`
    )
    node?.scrollIntoView({ block: 'start' })
    node?.setAttribute('data-settings-highlight', '')
    node?.querySelector<HTMLElement>('button, input')?.focus()
    setTimeout(() => node?.removeAttribute('data-settings-highlight'), 2300)
    return node
  }
  const scrollGroup = (anchor: string) => {
    const heading = doc.querySelector<HTMLElement>(`[data-anchor="${anchor}"] > h4`)
    heading?.scrollIntoView({ block: 'start' })
    heading?.focus()
  }
  const providerName = (id: string) => {
    if (id === 'anthropic') return t('settings:connections.companyAnthropic')
    const key = `settings:connections.providerNames.${id === 'openai-codex' ? 'openai' : id}`
    return i18n.exists(key)
      ? t(key as Extract<AppKey, `settings:connections.providerNames.${string}`>)
      : (customNames[id] ?? providers.find((provider) => provider.id === id)?.name ?? id)
  }
  const connected = statuses.filter((status) => status.connected)
  const statusFor = (id: string, oauth = false) =>
    oauth
      ? connectionStatus(statuses, id, 'oauth')
      : (connectionStatus(statuses, id, 'api_key') ?? connectionStatus(statuses, id, 'env'))
  // The slots of the speech chain a service is used in ("Fallback 1"), or ''.
  const voiceSlots = (service: HostedSpeechServiceId) =>
    joinedList(
      settings.voiceSpeechChain.flatMap((entry, index) =>
        entry.service === service ? [speechSlotName(index)] : []
      )
    )
  // What removing a speech key does to Voice: the slot it's used in is skipped, and with no
  // other usable entry voice stops.
  const voiceRemovalText = (service: HostedSpeechServiceId) =>
    [
      t('settings:connections.disconnect.voiceSlot', {
        service: service === 'groq' ? t('settings:connections.providerNames.groq') : t('settings:connections.deepgram'),
        slots: voiceSlots(service),
      }),
      speechChainReady(settings.voiceSpeechChain, { ...keys, [service]: 'missing' })
        ? ''
        : t('settings:connections.disconnect.voiceStops'),
    ]
      .filter(Boolean)
      .join(t('settings:connections.sentenceSeparator'))
  const removeDeepgram = async () => {
    const action = () => window.electronAPI.voiceKeyClear({ service: 'deepgram' })
    if (keys.deepgram === 'missing' || !voiceSlots('deepgram')) return action()
    await new Promise<void>((resolve, reject) =>
      setConfirm({
        title: t('settings:connections.disconnect.removeTitle', {
          company: t('settings:connections.deepgram'),
        }),
        body: voiceRemovalText('deepgram'),
        label: t('settings:connections.key.remove'),
        action: async () => {
          try {
            await action()
            resolve()
          } catch (error) {
            reject(error)
          }
        },
        cancel: resolve,
      })
    )
  }
  const remove = async (id: string) => {
    const current = statuses.find((status) => status.id === id && status.connected)
    const defaultUses = settings.agentDefaultModel?.provider === id
    // An environment key keeps chats working but never counts for Voice (Voice Models Decision 8),
    // so removing the saved key always takes Groq away from Voice.
    const chatsKeepEnvironmentKey = !!current?.environmentVariable
    const voiceUsesGroq =
      id === 'groq' &&
      keys.groq !== 'missing' &&
      !!voiceSlots('groq')
    const action = async () => {
      await window.electronAPI.authDelete(id)
      await refresh()
      requestAnimationFrame(() =>
        // A key row's [Add key], or a sign-in line's [Sign in].
        doc
          .querySelector<HTMLElement>(
            `[data-anchor="${id}"] button, [data-anchor="${id}-subscription"] button`
          )
          ?.focus()
      )
    }
    if (
      voiceUsesGroq ||
      (!current?.environmentVariable &&
        current?.health !== 'needsAttention' &&
        (connected.length === 1 || defaultUses) &&
        settings.agentDefaultModel !== null)
    ) {
      const company = providerName(id)
      const subscription = t(
        id === 'anthropic'
          ? 'settings:connections.claude'
          : id === 'openai-codex'
            ? 'settings:connections.chatgpt'
            : 'settings:connections.providerNames.copilot'
      )
      const selected = settings.agentDefaultModel
      const models = defaultUses && selected ? await window.electronAPI.agentListModels() : []
      const model = models.find(
        (model) => model.provider === selected?.provider && model.id === selected?.model
      )
      const defaultLabel = selected
        ? paidModelLabel({
            provider: selected.provider,
            id: selected.model,
            label: model?.label ?? selected.model,
            method: model?.method ?? current?.method,
            endpointName: model?.endpointName,
          })
        : ''
      const defaultSentence = defaultUses && !chatsKeepEnvironmentKey
        ? t(
            voiceUsesGroq
              ? 'settings:connections.disconnect.defaultChanges'
              : current?.method === 'oauth'
                ? 'settings:connections.disconnect.defaultSubscription'
                : 'settings:connections.disconnect.default',
            { model: defaultLabel }
          )
        : ''
      const body = voiceUsesGroq
        ? [
            voiceRemovalText('groq'),
            ...(chatsKeepEnvironmentKey ? [] : [t('settings:connections.disconnect.groqChats')]),
          ].join(t('settings:connections.sentenceSeparator'))
        : t('settings:connections.disconnect.body')
      await new Promise<void>((resolve, reject) =>
        setConfirm({
          title: t(
            voiceUsesGroq
              ? 'settings:connections.disconnect.groqTitle'
              : current?.method === 'oauth'
                ? 'settings:connections.disconnect.signOutTitle'
                : 'settings:connections.disconnect.removeTitle',
            { company, subscription }
          ),
          body: [body, defaultSentence]
            .filter(Boolean)
            .join(t('settings:connections.sentenceSeparator')),
          label: t(
            current?.method === 'oauth'
              ? 'settings:connections.signOut'
              : 'settings:connections.key.remove'
          ),
          action: async () => {
            try {
              await action()
              resolve()
            } catch (error) {
              reject(error)
            }
          },
          cancel: resolve,
        })
      )
    } else await action()
  }
  const renderKey = (provider: AuthProviderDescriptor) => {
    const status = statusFor(provider.id)
    const description =
      provider.id === 'openai'
        ? ''
        : [
            t('settings:connections.payPerUse'),
            provider.id === 'groq'
              ? t(
                  // Voice uses only a key saved here, never the environment's (Voice Models Decision 8).
                  status?.connected && status.method === 'env'
                    ? 'settings:connections.groqPurposeEnv'
                    : 'settings:connections.groqPurpose'
                )
              : provider.id === 'openrouter'
                ? t('settings:connections.openRouterPurpose')
                : '',
          ]
            .filter(Boolean)
            .join(t('settings:connections.sentenceSeparator'))
    return (
      <ConnectionKeyRow
        anchor={provider.id !== 'openai'}
        embedded={provider.id === 'openai'}
        methodLabel={provider.id === 'openai' ? t('settings:connections.apiKeyMethod') : undefined}
        key={provider.id}
        id={provider.id}
        name={providerName(provider.id)}
        description={description}
        stored={!!status?.connected && status.method === 'api_key'}
        environment={status?.environmentVariable}
        health={status?.health}
        onRetry={() => window.electronAPI.authRetry(provider.id)}
        helpUrl={provider.helpUrl}
        onSave={(key, requestId, skipCheck) =>
          window.electronAPI.authSaveApiKey({ id: provider.id, key: key, requestId, skipCheck })
        }
        onRemove={() => remove(provider.id)}
        onRefresh={refresh}
      />
    )
  }
  const keyProviders = providers.filter(
    (p) => p.kind === 'apiKey' && !['anthropic', 'openai'].includes(p.id)
  )
  const short = keyProviders
    .filter((p) => FIRST_PROVIDERS.includes(p.id) || statusFor(p.id)?.connected)
    .sort(
      (a, b) =>
        (FIRST_PROVIDERS.indexOf(a.id) < 0 ? 99 : FIRST_PROVIDERS.indexOf(a.id)) -
        (FIRST_PROVIDERS.indexOf(b.id) < 0 ? 99 : FIRST_PROVIDERS.indexOf(b.id))
    )
  const rest = keyProviders
    .filter((p) => !short.includes(p))
    .sort((a, b) => a.name.localeCompare(b.name))
  const expanded = showAll || !!query || rest.some((provider) => provider.id === targetAnchor)
  const companyIds = [
    ...new Set(connected.map((status) => (status.id === 'openai-codex' ? 'openai' : status.id))),
  ]
  const aiNames = companyIds.map((id) => {
    const status = connected.find(
      (item) => item.id === id || (id === 'openai' && item.id === 'openai-codex')
    )!
    const name = providerName(id)
    const method =
      status.method === 'env'
        ? t('settings:connections.environmentSummary')
        : id === 'anthropic' && status.method === 'oauth'
          ? t('settings:connections.subscription', { name: t('settings:connections.claude') })
          : ''
    return method ? t('settings:connections.subscriptionName', { company: name, method }) : name
  })
  const aiDetail =
    aiNames.length > 4
      ? t('settings:connections.moreConnections', {
          names: aiNames.slice(0, 4).join(t('settings:connections.listSeparator')),
          count: aiNames.length - 4,
        })
      : aiNames.join(t('settings:connections.listSeparator'))
  // Every speech service set up: Deepgram, Groq and each model server with speech models.
  const speechEndpoints = (keys.endpoints ?? []).filter((endpoint) => endpoint.speechModels.length)
  const voiceNames = [
    ...(keys.deepgram !== 'missing' ? [t('settings:connections.deepgram')] : []),
    ...(keys.groq !== 'missing' ? [t('settings:connections.providerNames.groq')] : []),
    ...speechEndpoints.map((endpoint) => endpoint.name),
  ]
  const groups = [
    {
      id: 'ai-models',
      name: t('settings:connections.aiModels'),
      connected: connected.length > 0,
      detail: aiDetail || t('settings:connections.aiEmpty'),
    },
    {
      id: 'voice',
      name: t('settings:connections.voice'),
      connected: voiceNames.length > 0,
      detail: joinedList(voiceNames) || t('settings:connections.optional'),
    },
    // The GitHub token is only used by the hidden skills catalog.
    ...(SKILLS_CATALOG_ENABLED
      ? [{
          id: 'github',
          name: t('settings:connections.github'),
          connected: token,
          detail: t(token ? 'settings:connections.token.saved' : 'settings:connections.optional'),
        }]
      : []),
  ]
  // A sign-in names its subscription ("Claude sign-in expired"); a key names its company.
  const aiProblemText = (status: AuthProviderStatus) =>
    status.method === 'oauth'
      ? t('settings:connections.summaryProblem.signInExpired', {
          name: t(
            status.id === 'openai-codex'
              ? 'settings:connections.chatgpt'
              : status.id === 'github-copilot'
                ? 'settings:connections.copilot'
                : 'settings:connections.claude'
          ),
        })
      : t('settings:connections.summaryProblem.keyRejected', { company: providerName(status.id) })
  const problems = [
    ...statuses
      .filter((status) => status.connected && status.health === 'needsAttention')
      .map((status) => ({
        group: 'ai-models',
        anchor:
          status.id === 'openai-codex' || status.id === 'github-copilot'
            ? `${status.id}-subscription`
            : status.id,
        text: aiProblemText(status),
      })),
    ...(['deepgram', 'groq', 'github'] as const)
      .filter((id) => id !== 'github' || SKILLS_CATALOG_ENABLED)
      .filter(
        (id) =>
          health[`${id}:${id === 'groq' && keys.groq === 'env' ? 'env' : 'api_key'}`] ===
          'needsAttention'
      )
      .map((id) => ({
        group: id === 'github' ? 'github' : 'voice',
        anchor: id === 'github' ? 'github-token' : id,
        text:
          id === 'github'
            ? t('settings:connections.summaryProblem.tokenRejected')
            : t('settings:connections.summaryProblem.serviceRejected', {
                company: t(
                  id === 'deepgram' ? 'settings:connections.deepgram' : 'settings:connections.providerNames.groq'
                ),
              }),
      })),
  ]
  const anthropicProvider = settingsAnchorMatches('anthropic', searchState)
    ? providers.find((provider) => provider.kind === 'apiKey' && provider.id === 'anthropic')
    : undefined
  return (
    <div data-settings-loading={!loaded || undefined}>
      {!query && (
        <ConnectionsSummary
          groups={groups}
          problems={problems}
          onGroup={scrollGroup}
          onProblem={scroll}
        />
      )}
      <ServerRows.Provider value={true}>
      <section className="connections-group" data-anchor="ai-models">
        {!query && (
          <>
            <h4 tabIndex={-1}>{t('settings:connections.aiModels')}</h4>
            <p>{t('settings:connections.aiPurpose')}</p>
          </>
        )}
        {anthropicProvider && (
          <AnthropicConnection
            provider={anthropicProvider!}
            statuses={statuses}
            onRemove={() => remove('anthropic')}
            onRefresh={refresh}
          />
        )}
        <ConnectionRow
          anchor="openai"
          name={t('settings:connections.openaiTitle')}
          help={t('settings:connections.openaiHelp')}
          hidden={
            !!query &&
            !settingsAnchorMatches('openai', searchState) &&
            !settingsAnchorMatches('openai-codex-subscription', searchState)
          }
        >
          <ConnectionSignInRow
            embedded
            methodLabel={t('settings:connections.chatgptSubscription')}
            id="openai-codex"
            name={t('settings:connections.chatgpt')}
            status={statusFor('openai-codex', true)}
            onRefresh={refresh}
            onRemove={() => remove('openai-codex')}
          />
          {providers
            .filter((provider) => provider.kind === 'apiKey' && provider.id === 'openai')
            .map(renderKey)}
        </ConnectionRow>
        {providers.some((provider) => provider.id === 'github-copilot') && (
          <ConnectionSignInRow
            title={t('settings:connections.providerNames.copilot')}
            id="github-copilot"
            name={t('settings:connections.copilot')}
            status={statusFor('github-copilot', true)}
            onRefresh={refresh}
            onRemove={() => remove('github-copilot')}
          />
        )}
        {short.map(renderKey)}
        {!!rest.length && !expanded && (
          <div className="connection-more">
            <SecondaryButton
              onClick={() => {
                setShowAll(true)
                requestAnimationFrame(() =>
                  doc.querySelector<HTMLElement>(`[data-anchor="${rest[0]?.id}"] button`)?.focus()
                )
              }}
            >
              <CaretDown size={12} aria-hidden />
              {t('settings:connections.showAll', { count: rest.length })}
            </SecondaryButton>
          </div>
        )}
        {expanded && rest.map(renderKey)}
        <CustomEndpointSettings statuses={statuses} onRefresh={refresh} />
      </section>
      </ServerRows.Provider>
      <section className="connections-group" data-anchor="voice">
        {!query && (
          <>
            <h4 tabIndex={-1}>{t('settings:connections.voice')}</h4>
            <p>{t('settings:connections.voicePurpose')}</p>
          </>
        )}
        <ConnectionKeyRow
          id="deepgram"
          onRetry={() => window.electronAPI.authRetry('deepgram')}
          rejectedStatus={t('settings:connections.deepgramRejected')}
          name={t('settings:connections.deepgram')}
          description={t('settings:connections.deepgramPurpose')}
          health={health['deepgram:api_key']}
          stored={keys.deepgram === 'stored'}
          helpUrl="https://console.deepgram.com/"
          onSave={async (key, requestId, skipCheck) =>
            await window.electronAPI.voiceKeySet({ id: 'deepgram', key, requestId, skipCheck })
          }
          onRemove={removeDeepgram}
          onRefresh={refresh}
        />
        <ConnectionRow
          name={t('settings:connections.providerNames.groq')}
          hidden={!!query && !settingsAnchorMatches('voice', searchState)}
          // Plan §7 Decision 10: "Text only after you stop.", and the same-key sentence only while
          // a key saved in AI models would be the one used (never for an environment-only key).
          help={t(
            keys.groq === 'missing' && statusFor('groq')?.method !== 'env'
              ? 'settings:connections.groqReference'
              : 'settings:connections.groqSpeechPurpose'
          )}
        >
          {keys.groq === 'missing' ? (
            <ConnectionLine
              actions={
                <SecondaryButton
                  onClick={() => {
                    const node = scroll('groq')
                    node?.querySelector<HTMLButtonElement>('button')?.click()
                  }}
                >
                  {t('settings:connections.groqAdd')}
                </SecondaryButton>
              }
            >
              <ConnectionStatus state="missing">
                {t(
                  statusFor('groq')?.method === 'env'
                    ? 'settings:connections.groqEnvNoKey'
                    : 'settings:connections.groqNoKey'
                )}
              </ConnectionStatus>
            </ConnectionLine>
          ) : (
            <ConnectionLine>
              <button className="connection-groq-reference" onClick={() => scroll('groq')}>
                {t('settings:connections.groqSavedText')}{' '}
                <span aria-hidden>{t('settings:connections.readyMark')}</span>
              </button>
            </ConnectionLine>
          )}
        </ConnectionRow>
        <ConnectionRow
          anchor="speech-model-servers"
          name={t('settings:connections.modelServers')}
          hidden={!!query && !settingsAnchorMatches('speech-model-servers', searchState)}
          help={t('settings:connections.modelServersHelp')}
        >
          {speechEndpoints.length ? (
            speechEndpoints.map((endpoint) => (
              <ConnectionLine key={endpoint.id}>
                <button className="connection-groq-reference" onClick={() => scroll(endpoint.id)}>
                  {t('settings:connections.modelServersLine', {
                    endpoint: endpoint.name,
                    count: endpoint.speechModels.length,
                  })}{' '}
                  <span aria-hidden>{t('settings:connections.readyMark')}</span>
                </button>
              </ConnectionLine>
            ))
          ) : (
            <ConnectionLine>
              <ConnectionStatus state="missing">
                {t('settings:connections.modelServersNone')}
              </ConnectionStatus>
            </ConnectionLine>
          )}
        </ConnectionRow>
      </section>
      {SKILLS_CATALOG_ENABLED && (
      <section className="connections-group" data-anchor="github">
        {!query && (
          <>
            <h4 tabIndex={-1}>{t('settings:connections.github')}</h4>
            <p>{t('settings:connections.githubPurpose')}</p>
          </>
        )}
        <ConnectionKeyRow
          token
          id="github-token"
          onRetry={() => window.electronAPI.authRetry('github')}
          name={t('settings:connections.githubToken')}
          description={token ? t('settings:connections.githubSavedPurpose') : ''}
          health={health['github:api_key']}
          stored={token}
          helpUrl="https://github.com/settings/tokens"
          onSave={async (key, requestId, skipCheck) =>
            await window.electronAPI.skillsSetToken({
              id: 'github',
              key: key,
              requestId,
              skipCheck,
            })
          }
          onRemove={async () => {
            await window.electronAPI.skillsSetToken({ id: 'github', key: null })
          }}
          onRefresh={refresh}
        />
      </section>
      )}
      {confirm && (
        <ConfirmDialog
          title={confirm.title}
          confirmLabel={confirm.label}
          onCancel={() => {
            confirm.cancel()
            setConfirm(undefined)
          }}
          onConfirm={() => {
            const action = confirm.action
            setConfirm(undefined)
            void action()
          }}
        >
          <p>{confirm.body}</p>
        </ConfirmDialog>
      )}
    </div>
  )
}
