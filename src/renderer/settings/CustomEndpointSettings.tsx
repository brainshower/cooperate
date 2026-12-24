import { Trans } from 'react-i18next'
import { useSettingsSearch, settingsAnchorMatches } from './SettingsSearchContext'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CustomOpenAIProvider, AuthProviderStatus } from '../../shared/types'
import { customProviderId } from '../../shared/customProviderId'
import { useT } from '../i18n'
import { useSettingsStore } from '../stores/settingsStore'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { ConnectionRow, ConnectionLine, ConnectionStatus } from './connections/ConnectionRow'
import { SettingsNotice } from './SettingsNotice'
import { useHostWindow } from '../lib/hostWindow'
import { Check, CircleNotch, CheckCircle, WarningCircle } from '@phosphor-icons/react'
import { Checkbox, SecondaryButton, TextInput } from './SettingsComponents'
import { useAppStore } from '../stores/appStore'
import { useJoinedServer } from '../lib/joinedServer'
import { isLoopbackAddress } from '../../shared/modelServerPlace'
import { SettingsLink } from './SettingsLink'
import { joinedList, speechSlotName } from './SpeechChain'
import type { SpeechModelCheck } from '../../shared/voice'
import { openAIApiBase } from '../../shared/openAIAddress'

const ENDPOINT_FIELDS = ['name', 'baseUrl', 'apiKey'] as const
type Lookup = Awaited<ReturnType<typeof window.electronAPI.agentCustomModelsListRemote>>
/** A typed speech model name and the API base and key field its check succeeded against. */
interface TypedName { name: string; base: string | null; key: string }

export function CustomEndpointSettings({
  onRefresh,
  statuses = [],
}: {
  onRefresh: () => Promise<void>
  statuses?: AuthProviderStatus[]
}) {
  const search = useSettingsSearch()
  const t = useT()
  const { doc, win } = useHostWindow()
  const [checking, setChecking] = useState(false)
  const [items, setItems] = useState<CustomOpenAIProvider[]>([])
  const [editing, setEditing] = useState<CustomOpenAIProvider>()
  const [result, setResult] = useState<Lookup>()
  const [selected, setSelected] = useState<string[]>([])
  const [manual, setManual] = useState('')
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const [invalidField, setInvalidField] = useState<(typeof ENDPOINT_FIELDS)[number]>()
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState<CustomOpenAIProvider>()
  const [retrying, setRetrying] = useState<string>()
  // Speech model names typed for a server that lists none, each added once its check succeeded,
  // with the address and key field it was checked against (Decision 7b). A name counts only while
  // both are unchanged; names the endpoint was saved with were checked against its saved address
  // and saved key (an empty key field).
  const [typedChecks, setTypedChecks] = useState<TypedName[]>([])
  const [typedName, setTypedName] = useState('')
  const [speechCheck, setSpeechCheck] = useState<SpeechModelCheck | 'checking'>()
  const checkGeneration = useRef(0)
  const generation = useRef(0)
  // In a workspace joined to a server app the model servers are the server's,
  // looked up from there (Always-On Server REQ-013, C-15).
  const selectedWorkspaceId = useAppStore((state) => state.selectedWorkspaceId)
  const voiceChain = useSettingsStore((state) => state.voiceSpeechChain)
  const server = useJoinedServer(selectedWorkspaceId)
  const joinedWorkspace = server !== null ? selectedWorkspaceId : undefined
  const refresh = useCallback(async () => {
    setItems(await (joinedWorkspace ? window.electronAPI.agentCustomModelsGet(joinedWorkspace) : window.electronAPI.agentCustomModelsGet()))
  }, [joinedWorkspace])
  useEffect(() => {
    void refresh()
    return window.electronAPI.onAuthChanged(() => void refresh())
  }, [refresh])
  const providerId = editing?.id
  const address = editing?.baseUrl ?? '',
    key = editing?.apiKey ?? ''
  // The address and key an explicit lookup last ran for: the lookup while typing then has nothing
  // to add, and must not replace that answer with one made without the saved key.
  const explicitFor = useRef<string>()
  /** Lists the address's models. `explicit` is the person's own act (leaving the address field,
   *  Refresh list, Retry): only then may an edited address get the endpoint's saved key; the lookup
   *  while typing sends it only to the saved address, checked in main (Plan §7 Decision 9, GAP-035). */
  const lookup = useCallback(async (explicit = false) => {
    const asked = `${address}\n${key}`
    if (!explicit && explicitFor.current === asked) return
    if (explicit) explicitFor.current = asked
    const current = ++generation.current
    if (!/^https?:\/\//i.test(address)) {
      setChecking(false)
      return
    }
    setChecking(true)
    try {
      const next = await window.electronAPI.agentCustomModelsListRemote({
        baseUrl: address,
        apiKey: key,
        providerId,
        ...(explicit ? { explicit: true } : {}),
        ...(joinedWorkspace ? { workspaceId: joinedWorkspace } : {}),
      })
      if (current === generation.current) setResult(next)
    } catch {
      if (current === generation.current) setResult({ result: 'unreachable' })
    } finally {
      if (current === generation.current) setChecking(false)
    }
  }, [address, key, providerId, joinedWorkspace])
  useEffect(() => {
    const requests = generation
    setResult(undefined)
    const timer = setTimeout(() => void lookup(), 800)
    return () => {
      clearTimeout(timer)
      requests.current++
      explicitFor.current = undefined
    }
  }, [lookup])
  // A changed address or key ends any check result shown, and drops a check still running.
  const addressBase = openAIApiBase(address)
  useEffect(() => {
    checkGeneration.current++
    setSpeechCheck(undefined)
  }, [addressBase, key])
  const typed = typedChecks
    .filter((check) => check.base !== null && check.base === addressBase && check.key === key)
    .map((check) => check.name)
  const restoreFocus = (id?: string) =>
    win.requestAnimationFrame(() =>
      doc
        .querySelector<HTMLElement>(
          id ? `[data-endpoint-id="${id}"] button` : '[data-endpoint-add] button'
        )
        ?.focus()
    )
  const cancel = () => {
    generation.current++
    const id = editing?.id
    setEditing(undefined)
    restoreFocus(id)
  }
  const open = (value?: CustomOpenAIProvider) => {
    setChecking(false)
    setResult(undefined)
    setEditing(
      value ? { ...value, apiKey: '' } : { id: '', name: '', baseUrl: '', apiKey: '', models: [] }
    )
    setSelected(value?.models ?? [])
    setManual(value?.models.join(', ') ?? '')
    setFilter('')
    setError('')
    setInvalidField(undefined)
    setTypedChecks(
      (value?.typedSpeechModels ?? []).map((name) => ({ name, base: openAIApiBase(value!.baseUrl), key: '' }))
    )
    setTypedName('')
    setSpeechCheck(undefined)
    checkGeneration.current++
    // The saved speech models follow the server: read its list fresh, once per opening (this
    // computer's endpoints only; a joined workspace's are the server's and Voice never uses them).
    if (value && !joinedWorkspace) void window.electronAPI.voiceSpeechModelsRefresh?.(value.id)
  }
  const validationError = (field?: (typeof ENDPOINT_FIELDS)[number]) => {
    if (!editing) return
    if (!field || field === 'name') {
      if (!editing.name.trim())
        return { field: 'name' as const, message: t('settings:connections.endpoint.nameRequired') }
      if (
        items.some(
          (item) =>
            item.id !== editing.id &&
            item.name.toLocaleLowerCase() === editing.name.trim().toLocaleLowerCase()
        )
      )
        return {
          field: 'name' as const,
          message: t('settings:connections.endpoint.duplicate', { name: editing.name.trim() }),
        }
    }
    if (!field || field === 'baseUrl') {
      try {
        const url = new URL(editing.baseUrl)
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
          throw new Error()
      } catch {
        return {
          field: 'baseUrl' as const,
          message: t('settings:connections.endpoint.addressInvalid'),
        }
      }
    }
  }
  const save = async () => {
    if (!editing || saving) return
    const invalid = validationError()
    if (invalid) {
      setInvalidField(invalid.field)
      setError(invalid.message)
      return
    }
    const models =
      result?.result === 'unlisted'
        ? manual
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : selected
    setSaving(true)
    try {
      // The speech models the form opened with may be older than the main process's fresh read:
      // they're sent only from this lookup (and the typed names from this form).
      const { speechModels: _opened, typedSpeechModels: _openedTyped, ...fields } = editing
      const cfg = {
        ...fields,
        id:
          fields.id ||
          customProviderId(
            editing.name,
            items.map((i) => i.id)
          ),
        apiKey: editing.apiKey,
        models,
        // Speech is sent from this computer, so a joined workspace's endpoints carry no speech models.
        ...(joinedWorkspace
          ? {}
          : {
              // From a lookup only: left out, the saved speech models are kept.
              ...(result?.result === 'ok' && result.speechModels ? { speechModels: result.speechModels } : {}),
              typedSpeechModels: typed,
            }),
      }
      await (joinedWorkspace
        ? window.electronAPI.agentCustomModelsSave(cfg, joinedWorkspace)
        : window.electronAPI.agentCustomModelsSave(cfg))
      const id = editing.id
      setEditing(undefined)
      await refresh()
      await onRefresh()
      restoreFocus(id)
    } catch {
      setError(t('settings:connections.key.saveFailed'))
    } finally {
      setSaving(false)
    }
  }
  const allModels = [
    ...new Set([...(editing?.models ?? []), ...(result?.result === 'ok' ? result.models : [])]),
  ]
  if (!settingsAnchorMatches('custom-endpoints', search)) return null
  // The speech models the server lists and the names typed for it, and where Voice uses each.
  // A joined workspace's endpoints are the server's: Voice uses this computer's own, so the row
  // isn't shown there at all.
  const listedSpeech = (result?.result === 'ok' && result.speechModels) || []
  const speechModels = [...new Set([...listedSpeech, ...typed])]
  // A server that lists no models (or doesn't answer the list request) gets a typed name with Check.
  const typeSpeech =
    !!address &&
    (result?.result === 'unlisted' ||
      (result?.result === 'ok' && !result.models.length && !listedSpeech.length))
  const showSpeech = !joinedWorkspace && (speechModels.length > 0 || typeSpeech)
  const checkSpeechModel = async () => {
    const model = typedName.trim()
    if (!model || speechCheck === 'checking') return
    const current = ++checkGeneration.current
    const checked = { base: addressBase, key }
    setSpeechCheck('checking')
    let answer: SpeechModelCheck
    try {
      answer = await window.electronAPI.voiceSpeechModelCheck({
        baseUrl: address,
        model,
        ...(key ? { apiKey: key } : {}),
        ...(providerId ? { providerId } : {}),
      })
    } catch {
      answer = { result: 'unreachable' }
    }
    if (current !== checkGeneration.current) return
    setSpeechCheck(answer)
    if (answer.result !== 'ready') return
    setTypedChecks((names) => [...names.filter((name) => name.name !== model), { name: model, ...checked }])
    setTypedName('')
  }
  const speechCheckText = (check: SpeechModelCheck | 'checking') =>
    check === 'checking'
      ? t('settings:connections.endpoint.speechCheck.checking')
      : check.result === 'error'
        ? t('settings:connections.endpoint.speechCheck.error', { status: check.status })
        : t(`settings:connections.endpoint.speechCheck.${check.result === 'no-model' ? 'noModel' : check.result}`)
  const voiceSlot = (model: string) => {
    if (joinedWorkspace || !editing?.id) return -1
    return voiceChain.findIndex(
      (entry) =>
        entry.service === 'speech-server' &&
        entry.endpointId === editing.id &&
        entry.model === model
    )
  }
  const validateField = (field: (typeof ENDPOINT_FIELDS)[number]) => {
    const invalid = validationError(field)
    if (invalid) {
      setInvalidField(invalid.field)
      setError(invalid.message)
      return
    }
    if (field === 'baseUrl') void lookup(true)
  }

  // A field's error, or a successful lookup, takes the place of its help line.
  const fieldError = (field: (typeof ENDPOINT_FIELDS)[number]) =>
    invalidField === field ||
    (field === 'apiKey' && (result?.result === 'rejected' || result?.result === 'needs-key')) ||
    (field === 'baseUrl' && result?.result === 'unreachable' && !editing?.id)
  const retry = async (id: string) => {
    if (retrying) return
    setRetrying(id)
    try {
      await window.electronAPI.authRetry(id)
      await onRefresh()
    } finally {
      setRetrying(undefined)
    }
  }
  const fieldLabel = (field: (typeof ENDPOINT_FIELDS)[number]) =>
    t(
      field === 'name'
        ? 'settings:connections.endpoint.name'
        : field === 'baseUrl'
          ? 'settings:connections.endpoint.address'
          : 'settings:connections.endpoint.key'
    )
  // Removing the endpoint changes the default model in the same cases as removing any other AI
  // connection: it is the default model's connection, or the only one connected, and a specific
  // default is set (First available needs no warning).
  const removeChangesDefault = (id: string) => {
    const selected = useSettingsStore.getState().agentDefaultModel
    const current = statuses.find((status) => status.id === id && status.connected)
    const onlyConnection =
      !!current && statuses.filter((status) => status.connected).length === 1
    return (
      selected !== null &&
      current?.health !== 'needsAttention' &&
      (selected.provider === id || onlyConnection)
    )
  }
  // Chat models as before; a server with speech models counts them too, alone when it has no chat
  // models ("2 speech models", never "0 models"). A joined workspace's servers aren't used for speech.
  const modelCountText = (item: CustomOpenAIProvider) => {
    const speech = joinedWorkspace
      ? 0
      : new Set([...(item.speechModels ?? []), ...(item.typedSpeechModels ?? [])]).size
    // Each count stays on one line: the row breaks only between counts (DGAP-013).
    const chat = t('settings:connections.endpoint.modelCount', { count: item.models.length })
    if (!speech) return <span className="endpoint-model-count">{chat}</span>
    const speechCount = t('settings:connections.endpoint.speechModelCount', { count: speech })
    return item.models.length ? (
      <Trans
        ns="settings"
        i18nKey="connections.endpoint.modelCounts"
        values={{ chat, speech: speechCount }}
        components={{ keep: <span className="endpoint-model-count" /> }}
      />
    ) : (
      <span className="endpoint-model-count">{speechCount}</span>
    )
  }
  // The slots of this computer's speech chain an endpoint is used in ("Fallback 1"), or ''.
  const voiceSlots = (id: string) =>
    joinedWorkspace
      ? ''
      : joinedList(
          voiceChain.flatMap((entry, index) =>
            entry.service === 'speech-server' && entry.endpointId === id ? [speechSlotName(index)] : []
          )
        )
  return (
    <div data-anchor="custom-endpoints" className="connection-endpoints">
      {editing ? (
        <div className="connection-endpoint-form" data-editing={!!editing.id || undefined}>
          <h5>
            {t(
              editing.id
                ? 'settings:connections.endpoint.editTitle'
                : 'settings:connections.endpoint.addTitle',
              { name: items.find((item) => item.id === editing.id)?.name }
            )}
          </h5>
          <p className="connection-help mb-3.5">{t('settings:connections.endpoint.intro')}</p>
          <div className="connection-endpoint-grid">
            {ENDPOINT_FIELDS.map((field) => (
              <div key={field} className="contents">
                <label htmlFor={`endpoint-${field}`}>{fieldLabel(field)}</label>
                <div>
                  <TextInput
                    id={`endpoint-${field}`}
                    ariaDescribedBy={fieldError(field) ? `endpoint-${field}-error` : undefined}
                    ariaLabel={fieldLabel(field)}
                    disabled={saving}
                    invalid={fieldError(field)}
                    value={editing[field]}
                    onChange={(value) => {
                      setEditing({ ...editing, [field]: value })
                      setInvalidField(undefined)
                      setError('')
                    }}
                    type={field === 'apiKey' ? 'password' : 'text'}
                    placeholder={
                      field === 'apiKey' ? t('settings:connections.endpoint.optional') : undefined
                    }
                    onBlur={() => validateField(field)}
                    layoutClassName="w-full px-[11px]"
                  />
                  {!fieldError(field) && !(field === 'baseUrl' && result?.result === 'ok') && (
                    <p className="connection-caption mt-[5px]">
                      {field === 'name' ? (
                        t('settings:connections.endpoint.nameHelp')
                      ) : field === 'baseUrl' ? (
                        <Trans
                          ns="settings"
                          i18nKey="connections.endpoint.addressHelp"
                          components={{ code: <code /> }}
                        />
                      ) : (
                        t('settings:connections.endpoint.keyHelp')
                      )}
                    </p>
                  )}
                  {invalidField === field && error && (
                    <p
                      id={`endpoint-${field}-error`}
                      role="alert"
                      className="connection-field-error mt-[5px]"
                    >
                      {error}
                    </p>
                  )}
                  {field === 'baseUrl' && result?.result === 'ok' && (
                    <p className="connection-endpoint-found">
                      <CheckCircle size={13} aria-hidden />
                      {server !== null
                        ? t('settings:connections.endpoint.foundFromServer', { server, count: result.models.length })
                        : result.typed && result.speechModels
                          ? t('settings:connections.endpoint.foundTyped', {
                              chat: t('settings:connections.endpoint.chatModelCount', { count: result.models.length }),
                              speech: t('settings:connections.endpoint.speechModelCount', { count: result.speechModels.length }),
                            })
                          : t('settings:connections.endpoint.found', { count: result.models.length })}
                    </p>
                  )}
                  {field === 'baseUrl' && result?.result === 'unreachable' && !editing.id && (
                    <p id="endpoint-baseUrl-error" className="connection-field-error mt-[5px]">
                      {server !== null
                        ? `${t('settings:connections.endpoint.unreachableFromServer', { server, address: editing.baseUrl })}${
                            isLoopbackAddress(editing.baseUrl)
                              ? ` ${t('settings:connections.endpoint.loopbackOnServer', { server })}`
                              : ''
                          }`
                        : t('settings:connections.endpoint.unreachableNew', {
                            address: editing.baseUrl,
                          })}{' '}
                      <button className="text-link" onClick={() => void lookup(true)}>
                        {t('settings:connections.retry')}
                      </button>
                    </p>
                  )}
                  {field === 'apiKey' &&
                    (result?.result === 'rejected' || result?.result === 'needs-key') && (
                      <p
                        id="endpoint-apiKey-error"
                        role="alert"
                        className="connection-field-error mt-[5px]"
                      >
                        {t(
                          result.result === 'rejected'
                            ? 'settings:connections.endpoint.rejected'
                            : 'settings:connections.endpoint.needs-key'
                        )}
                      </p>
                    )}
                </div>
              </div>
            ))}
            <label>
              {t('settings:connections.endpoint.modelsLabel')}{' '}
              <span className="connection-label-optional">
                {t('settings:connections.endpoint.optional')}
              </span>
            </label>
            <div>
              {result?.result === 'unreachable' && editing.id && (
                <SettingsNotice className="mb-3">
                  {t('settings:connections.endpoint.unreachable')}
                </SettingsNotice>
              )}
              {result?.result === 'unlisted' ? (
                <>
                  <SettingsNotice>{t('settings:connections.endpoint.unlisted')}</SettingsNotice>
                  <TextInput
                    ariaLabel={t('settings:connections.endpoint.models')}
                    value={manual}
                    onChange={setManual}
                    layoutClassName="w-full px-[11px] mt-3"
                  />
                </>
              ) : (
                <div className="connection-model-box">
                  {!!allModels.length && (
                    <div className="connection-model-top">
                      {allModels.length > 8 && (
                        <TextInput
                          value={filter}
                          onChange={setFilter}
                          placeholder={t('settings:connections.endpoint.filter')}
                          layoutClassName="min-w-0 flex-1 px-[11px]"
                        />
                      )}
                      <span>
                        {t('settings:connections.endpoint.selectionCount', {
                          selected: selected.length,
                          total: allModels.length,
                        })}
                      </span>
                    </div>
                  )}
                  <div className="connection-model-list">
                    {checking ? (
                      <div className="connection-model-empty">
                        <CircleNotch size={14} className="animate-spin" aria-hidden />
                        {t('settings:connections.endpoint.checking')}
                      </div>
                    ) : allModels.length ? (
                      allModels
                        .filter((id) => id.toLowerCase().includes(filter.toLowerCase()))
                        .map((id) => (
                          <label key={id} className="connection-model-row">
                            <Checkbox
                              label={id}
                              checked={selected.includes(id)}
                              onChange={(checked) =>
                                setSelected(
                                  checked ? [...selected, id] : selected.filter((s) => s !== id)
                                )
                              }
                            />
                            <span className="connection-model-id">{id}</span>
                            {result?.result === 'ok' && !result.models.includes(id) && (
                              <span className="connection-model-note">
                                {t('settings:connections.endpoint.missing')}
                              </span>
                            )}
                          </label>
                        ))
                    ) : (
                      <div className="connection-model-empty">
                        {t(
                          !address
                            ? 'settings:connections.endpoint.beforeAddress'
                            : result?.result === 'needs-key' || result?.result === 'rejected'
                              ? 'settings:connections.endpoint.keyNeededHelp'
                              : 'settings:connections.endpoint.noModels'
                        )}
                      </div>
                    )}
                  </div>
                  <div className="connection-model-footer">
                    {!!allModels.length && (
                      <>
                        <button onClick={() => setSelected(allModels)}>
                          {t('settings:connections.endpoint.selectAll')}
                        </button>
                        <button onClick={() => setSelected([])}>
                          {t('settings:connections.endpoint.clear')}
                        </button>
                      </>
                    )}
                    <button className="ml-auto" onClick={() => void lookup(true)}>
                      {t(
                        result?.result === 'unreachable'
                          ? 'settings:connections.retry'
                          : 'settings:connections.endpoint.refresh'
                      )}
                    </button>
                  </div>
                </div>
              )}
              {result?.result !== 'unlisted' && (
                <p className="connection-caption mt-[5px]">
                  {t('settings:connections.endpoint.chatOptional')}
                </p>
              )}
            </div>
            {showSpeech && (
              <>
                <span className="connection-endpoint-label">
                  {t('settings:connections.endpoint.speechModels')}
                </span>
                <div data-endpoint-speech-models>
                  {typeSpeech && (
                    <div className="mb-2.5" data-endpoint-speech-typed>
                      <div className="flex items-center gap-2">
                        <TextInput
                          ariaLabel={t('settings:connections.endpoint.speechTyped')}
                          placeholder={t('settings:connections.endpoint.speechTypedPlaceholder')}
                          value={typedName}
                          disabled={saving}
                          onChange={(value) => {
                            setTypedName(value)
                            if (speechCheck !== 'checking') setSpeechCheck(undefined)
                          }}
                          onKeyDown={(event) => {
                            if (event.key !== 'Enter') return
                            event.preventDefault()
                            void checkSpeechModel()
                          }}
                          layoutClassName="min-w-0 flex-1 px-[11px]"
                        />
                        <SecondaryButton
                          size="regular"
                          disabled={!typedName.trim() || speechCheck === 'checking' || saving}
                          onClick={() => void checkSpeechModel()}
                        >
                          {t('settings:connections.endpoint.speechCheck.button')}
                        </SecondaryButton>
                      </div>
                      <p role="status" className="mt-[5px] min-h-[19.5px]">
                        {speechCheck && (
                          <ConnectionStatus
                            state={
                              speechCheck === 'checking'
                                ? 'busy'
                                : speechCheck.result === 'ready'
                                  ? 'connected'
                                  : speechCheck.result === 'unreachable'
                                    ? 'unreachable'
                                    : 'attention'
                            }
                          >
                            {speechCheckText(speechCheck)}
                          </ConnectionStatus>
                        )}
                      </p>
                    </div>
                  )}
                  {speechModels.length > 0 && (
                    <>
                      <ul className="connection-speech-models">
                        {speechModels.map((model) => {
                          const slot = voiceSlot(model)
                          const isTyped = typed.includes(model) && !listedSpeech.includes(model)
                          return (
                            <li key={model} data-used={slot >= 0 || undefined}>
                              {slot >= 0 && <Check size={13} aria-hidden />}
                              <span>{model}</span>
                              {slot >= 0 && (
                                <span className="connection-speech-used">
                                  {t('settings:connections.endpoint.speechUsed', {
                                    slot:
                                      slot === 0
                                        ? t('settings:connections.endpoint.speechUsedPrimary')
                                        : t('settings:connections.endpoint.speechUsedFallback', { n: slot }),
                                  })}
                                </span>
                              )}
                              {isTyped && (
                                <button
                                  type="button"
                                  className="text-link ml-auto"
                                  aria-label={t('settings:connections.endpoint.speechRemove', { model })}
                                  onClick={() => setTypedChecks((names) => names.filter((name) => name.name !== model))}
                                >
                                  {t('settings:common.remove')}
                                </button>
                              )}
                            </li>
                          )
                        })}
                      </ul>
                      <p className="connection-caption mt-[6px]">
                        <Trans
                          ns="settings"
                          i18nKey="connections.endpoint.speechChoose"
                          components={{
                            target: <SettingsLink section="voice" anchor="speech-services" />,
                          }}
                        />
                      </p>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
          {error && !invalidField && (
            <p role="alert" className="connection-field-error">
              {error}
            </p>
          )}
          <div className="connection-endpoint-actions">
            <SecondaryButton className="connection-ghost" onClick={cancel}>
              {t('settings:common.cancel')}
            </SecondaryButton>
            <SecondaryButton
              className="connection-primary"
              disabled={saving}
              onClick={() => void save()}
            >
              {t(saving ? 'settings:connections.key.saving' : 'settings:common.save')}
            </SecondaryButton>
          </div>
        </div>
      ) : (
        <ConnectionRow name={t('settings:connections.endpoint.title')}>
          {items.length > 0 && (
            <p className="connection-help">{t('settings:connections.endpoint.purpose')}</p>
          )}
          {error && (
            <p role="alert" className="connection-field-error">
              {error}
            </p>
          )}
          {items.map((item) => (
            <div key={item.id} data-endpoint-id={item.id} className="connection-lines">
              <ConnectionLine
                actions={
                  <>
                    <SecondaryButton onClick={() => open(item)}>
                      {t('settings:connections.endpoint.edit')}
                    </SecondaryButton>
                    <SecondaryButton
                      className="connection-danger"
                      onClick={() => setRemoving(item)}
                    >
                      {t('settings:common.remove')}
                    </SecondaryButton>
                  </>
                }
              >
                <ConnectionStatus
                  state={
                    statuses.find((status) => status.id === item.id)?.health === 'unreachable'
                      ? 'unreachable'
                      : 'connected'
                  }
                >
                  {item.name}
                  {t('settings:connections.methodSeparator')}
                  <code>{item.baseUrl}</code>
                  {t('settings:connections.methodSeparator')}
                  {modelCountText(item)}
                </ConnectionStatus>
              </ConnectionLine>
              {statuses.find((status) => status.id === item.id)?.health === 'unreachable' && (
                <ConnectionLine
                  actions={
                    <SecondaryButton
                      className="connection-retry"
                      disabled={retrying === item.id}
                      onClick={() => void retry(item.id)}
                    >
                      {retrying === item.id && (
                        <CircleNotch size={12} className="animate-spin" aria-hidden />
                      )}
                      {t('settings:connections.retry')}
                    </SecondaryButton>
                  }
                >
                  <span className="connection-unreachable">
                    <WarningCircle size={14} aria-hidden />
                    {t('settings:connections.key.cantReach', { company: item.name })}
                  </span>
                </ConnectionLine>
              )}
            </div>
          ))}
          {(!search.query || !items.length) && (
            <div data-endpoint-add className="connection-line">
              {!items.length && (
                <p className="connection-help">{t('settings:connections.endpoint.purpose')}</p>
              )}
              <SecondaryButton onClick={() => open()}>
                {t(
                  items.length
                    ? 'settings:connections.endpoint.add'
                    : 'settings:connections.endpoint.addFirst'
                )}
              </SecondaryButton>
            </div>
          )}
        </ConnectionRow>
      )}
      {removing && (
        <ConfirmDialog
          title={t('settings:connections.endpoint.removeTitle', { name: removing.name })}
          confirmLabel={t('settings:common.remove')}
          onCancel={() => {
            const id = removing.id
            setRemoving(undefined)
            restoreFocus(id)
          }}
          onConfirm={() => {
            const item = removing
            setRemoving(undefined)
            if (!items.some((current) => current.id === item.id)) return
            void (joinedWorkspace
              ? window.electronAPI.agentCustomModelsDelete(item.id, joinedWorkspace)
              : window.electronAPI.agentCustomModelsDelete(item.id))
              .then(async () => {
                if (useSettingsStore.getState().agentDefaultModel?.provider === item.id)
                  useSettingsStore.getState().setSetting('agentDefaultModel', null)
                await refresh()
                await onRefresh()
                restoreFocus()
              })
              .catch(() => setError(t('settings:connections.endpoint.removeFailed')))
          }}
        >
          <p>{t('settings:connections.endpoint.removeBody')}</p>
          {voiceSlots(removing.id) && (
            <p className="mt-3">
              {t('settings:connections.disconnect.endpointSlot', {
                service: removing.name,
                slots: voiceSlots(removing.id),
              })}
            </p>
          )}
          {removeChangesDefault(removing.id) && (
            <p className="mt-3">{t('settings:connections.disconnect.defaultChanges')}</p>
          )}
        </ConfirmDialog>
      )}
    </div>
  )
}
