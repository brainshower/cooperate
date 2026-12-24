import { useEffect, useState } from 'react'
import { Check, Plus, X } from '@phosphor-icons/react'
import type { ToolField, ToolKind, ToolRecord, ToolSecretStatus, ToolTestResult } from '../../shared/externalTools/types'
import { toolSlug } from '../../shared/externalTools/pasteParse'
import { messageText, type AppKey } from '../../shared/i18n'
import { shownText } from '../../shared/i18n/messageError'
import { useT } from '../i18n'

interface FieldDraft { id: number; name: string; value: string; secret: boolean; replacing?: boolean; removing?: boolean }
const TOOL_KINDS = ['web', 'program'] as const
const WEB_AUTH = ['browser', 'key', 'none'] as const

function fieldRows(values?: Record<string, ToolField>): FieldDraft[] {
  return Object.entries(values ?? {}).map(([name, field], id) => ({
    id, name, value: field.secret ? '' : field.value ?? '', secret: field.secret,
  }))
}

function FieldList({ rows, setRows, prefix, stored, busy }: {
  rows: FieldDraft[]
  setRows: (rows: FieldDraft[]) => void
  prefix: 'header' | 'env'
  stored: ToolSecretStatus
  busy: boolean
}) {
  const t = useT()
  const update = (id: number, patch: Partial<FieldDraft>) => setRows(rows.map(row => row.id === id ? { ...row, ...patch } : row))
  const web = prefix === 'header'
  return (
    <fieldset className="external-tools-field" disabled={busy}>
      <legend>{t(web ? 'externalTools:form.headers' : 'externalTools:form.environment')}</legend>
      <small>{t(web ? 'externalTools:form.headersHelp' : 'externalTools:form.environmentHelp')}</small>
      {rows.map(row => {
        const hasSecret = row.secret && stored[`${prefix}:${row.name}`]?.stored && !row.removing
        return (
          <div className="external-tools-field-row" key={row.id}>
            <input aria-label={t('externalTools:form.fieldName')} value={row.name} readOnly={hasSecret}
              onChange={event => update(row.id, { name: event.target.value })} />
            {hasSecret && !row.replacing ? <div className="external-tools-button-row">
              <span className="external-tools-action-tag">{t('externalTools:form.stored')}</span>
              <button type="button" className="external-tools-button" onClick={() => update(row.id, { replacing: true })}>{t('externalTools:form.replace')}</button>
              <button type="button" className="external-tools-button" onClick={() => update(row.id, { removing: true, value: '' })}>{t('externalTools:form.remove')}</button>
            </div> : <input aria-label={t('externalTools:form.fieldValue')} value={row.value}
              type={row.secret ? 'password' : 'text'} autoComplete={row.secret ? 'new-password' : 'off'}
              onChange={event => update(row.id, { value: event.target.value })} />}
            <button type="button" className="external-tools-button" disabled={hasSecret}
              aria-pressed={row.secret} onClick={() => update(row.id, { secret: !row.secret })}>
              {t(row.secret ? 'externalTools:form.secret' : 'externalTools:form.text')}
            </button>
            <button type="button" className="external-tools-more" aria-label={t('externalTools:form.removeField')}
              disabled={hasSecret} onClick={() => setRows(rows.filter(entry => entry.id !== row.id))}>
              <X size={12} />
            </button>
          </div>
        )
      })}
      <button type="button" className="external-tools-more self-start" aria-label={t('externalTools:form.addField')}
        onClick={() => setRows([...rows, { id: Math.max(-1, ...rows.map(row => row.id)) + 1, name: '', value: '', secret: false }])}>
        <Plus size={13} />
      </button>
    </fieldset>
  )
}

export function AddToolForm({ tools, existing, prefill, registered, onDone, onCancel }: {
  tools: readonly ToolRecord[]
  existing?: ToolRecord
  prefill?: ToolRecord
  registered?: { name?: string; url?: string }
  onDone: (record: ToolRecord) => void
  onCancel: () => void
}) {
  const t = useT()
  const initial = existing ?? prefill
  const [name, setName] = useState(initial?.name ?? registered?.name ?? '')
  const [kind, setKind] = useState<ToolKind>(initial?.kind ?? 'web')
  const [url, setUrl] = useState(initial?.url ?? registered?.url ?? '')
  const [command, setCommand] = useState(initial?.command ?? '')
  const [argv, setArgv] = useState(initial?.args?.join('\n') ?? '')
  const [signIn, setSignIn] = useState<ToolRecord['signIn']>(initial?.signIn ?? (registered ? 'browser' : 'none'))
  const [headers, setHeaders] = useState(() => fieldRows(initial?.headers))
  const [env, setEnv] = useState(() => fieldRows(initial?.env))
  const [stored, setStored] = useState<ToolSecretStatus>({})
  const [apiKey, setApiKey] = useState('')
  const [importKeys, setImportKeys] = useState<Record<string, string>>({})
  const importedKeys = kind !== initial?.kind ? [] : kind === 'web'
    ? (existing?.credentialQuery ?? []).map(key => ({ id: `query:${key}`, label: key }))
    : (existing?.credentialArgs ?? []).map(index => ({ id: `arg:${index}`, label: t('externalTools:import.argumentKey', { index: index + 1 }) }))
  const [registrationOpen, setRegistrationOpen] = useState(!!registered)
  const [clientId, setClientId] = useState(existing?.oauthClient?.clientId ?? '')
  const [clientSecret, setClientSecret] = useState('')
  const [replaceClientSecret, setReplaceClientSecret] = useState(false)
  const [removeClientSecret, setRemoveClientSecret] = useState(false)
  const [removeKey, setRemoveKey] = useState(false)
  const [replaceKey, setReplaceKey] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ToolTestResult>()
  const [failure, setFailure] = useState('')
  const [attempted, setAttempted] = useState(false)
  const api = window.electronAPI.externalTools

  useEffect(() => {
    if (!existing) return
    let current = true
    void api.secretStatus(existing.id).then(values => { if (current) setStored(values) },
      () => { if (current) setFailure(t('externalTools:errors.loadFailed')) })
    return () => { current = false }
  }, [api, existing, t])

  const duplicate = tools.some(tool => tool.id !== existing?.id && tool.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase())
  const address = URL.parse(url.trim())
  const nameError: AppKey | undefined = !name.trim() ? 'externalTools:form.nameRequired' : duplicate ? 'externalTools:form.duplicateName' : undefined
  const urlError = kind === 'web' && (!address || !['http:', 'https:'].includes(address.protocol) || address.username || address.password)
  const commandError = kind === 'program' && !command.trim()

  function draft() {
    const base = toolSlug(name)
    let id = existing?.id ?? base
    let suffix = 2
    while (!existing && tools.some(tool => tool.id === id)) id = `${base}-${suffix++}`
    const credentials = Object.fromEntries(importedKeys.flatMap(({ id }) => importKeys[id] ? [[id, importKeys[id]]] : []))
    const clear: string[] = []
    const entries = (rows: FieldDraft[], prefix: 'header' | 'env') => Object.fromEntries(rows.flatMap(row => {
      if (!row.name.trim()) return []
      const label = row.name.trim()
      const key = `${prefix}:${label}`
      if (row.secret && row.value) credentials[key] = row.value
      else if (stored[key]?.stored && (row.removing || !row.secret)) clear.push(key)
      const field: ToolField = row.secret ? { secret: true } : { secret: false, value: row.value }
      return [[label, field]]
    }))
    if (apiKey) credentials.key = apiKey
    if (removeKey) clear.push('key')
    if (clientSecret && kind === 'web' && signIn === 'browser') credentials.oauthClientSecret = clientSecret
    if (removeClientSecret) clear.push('oauthClientSecret')
    const oauthClient = kind === 'web' && signIn === 'browser' && clientId.trim()
      ? { clientId: clientId.trim(), hasSecret: !!clientSecret || (!!stored.oauthClientSecret?.stored && !removeClientSecret) }
      : undefined
    const tool: ToolRecord = {
      ...initial,
      id, name: name.trim(), kind,
      signIn: kind === 'web' ? signIn : 'none',
      oauthClient,
      credentialArgs: kind === 'program' ? existing?.credentialArgs : undefined,
      credentialQuery: kind === 'web' ? existing?.credentialQuery : undefined,
      enabled: existing?.enabled ?? true, actions: existing?.actions ?? {},
      addedBy: initial?.addedBy ?? 'form',
      ...(kind === 'web'
        ? { url: url.trim(), headers: entries(headers, 'header') }
        : { command: command.trim(), args: argv ? argv.split(/\r?\n/) : [], env: entries(env, 'env') }),
    }
    return { tool, credentials, clear }
  }

  async function submit(add: boolean) {
    setAttempted(true)
    if (busy || nameError || urlError || commandError) return
    setBusy(true)
    setResult(undefined)
    setFailure('')
    try {
      const { tool, credentials, clear } = draft()
      if (add) {
        const saved = await api.saveDraft(tool, credentials, clear, Boolean(existing))
        await api.test(saved, undefined, true)
        onDone(saved)
      } else {
        setResult(await api.test(tool, credentials))
      }
    } catch (error) {
      setFailure(error instanceof Error ? shownText(error.message) : t('externalTools:errors.saveFailed'))
    } finally {
      setBusy(false)
    }
  }

  const storedKey = stored.key?.stored && !removeKey
  return (
    <form className="external-tools-form" onSubmit={event => { event.preventDefault(); void submit(true) }}
      onChange={() => setResult(undefined)}>
      <label className="external-tools-field">{t('externalTools:form.name')}
        <small>{t('externalTools:form.nameHelp')}</small>
        <input value={name} onChange={event => setName(event.target.value)} disabled={busy} aria-invalid={attempted && !!nameError} />
        {attempted && nameError && <span className="external-tools-field-error" role="alert">{t(nameError)}</span>}
      </label>
      <fieldset className="external-tools-field" disabled={busy}>
        <legend>{t('externalTools:form.how')}</legend>
        <small>{t('externalTools:form.howHelp')}</small>
        <div className="external-tools-tabs">
          {TOOL_KINDS.map(value => <button type="button" key={value} aria-pressed={kind === value}
            onClick={() => { setKind(value); setResult(undefined) }}>{t(`externalTools:form.${value}`)}</button>)}
        </div>
      </fieldset>
      {kind === 'web' ? <>
        <label className="external-tools-field">{t('externalTools:form.address')}
          <small>{t('externalTools:form.addressHelp')}</small>
          <input value={url} onChange={event => setUrl(event.target.value)} disabled={busy} aria-invalid={attempted && !!urlError} />
          {attempted && urlError && <span className="external-tools-field-error" role="alert">{t('externalTools:form.addressInvalid')}</span>}
        </label>
        <fieldset className="external-tools-field" disabled={busy}>
          <legend>{t('externalTools:form.signIn')}</legend>
          <small>{t('externalTools:form.signInHelp')}</small>
          <div className="external-tools-tabs">
            {WEB_AUTH.map(value => <button type="button" key={value} aria-pressed={signIn === value}
              onClick={() => { setSignIn(value); setResult(undefined) }}>{t(`externalTools:form.${value}`)}</button>)}
          </div>
        </fieldset>
        {signIn === 'key' && (!prefill || !headers.some(row => row.secret && row.name.trim())) && !importedKeys.length && (storedKey && !replaceKey ? <div className="external-tools-button-row">
          <span className="external-tools-action-tag">{t('externalTools:form.stored')}</span>
          <button type="button" className="external-tools-button" onClick={() => setReplaceKey(true)}>{t('externalTools:form.replace')}</button>
          <button type="button" className="external-tools-button" onClick={() => setRemoveKey(true)}>{t('externalTools:form.remove')}</button>
        </div> : <label className="external-tools-field">{t('externalTools:form.key')}
          <small>{t('externalTools:form.keyHelp')}</small>
          <input type="password" autoComplete="new-password" value={apiKey} disabled={busy} onChange={event => setApiKey(event.target.value)} />
        </label>)}
        {signIn === 'browser' && <details className="external-tools-registered-client" open={registrationOpen}
          onToggle={event => setRegistrationOpen(event.currentTarget.open)}>
          <summary>{t('externalTools:form.registeredClient')}</summary>
          <small>{t('externalTools:form.registeredClientHelp')}</small>
          <label className="external-tools-field">{t('externalTools:google.clientId')}
            <input value={clientId} disabled={busy} onChange={event => setClientId(event.target.value)} autoComplete="off" />
          </label>
          {stored.oauthClientSecret?.stored && !replaceClientSecret && !removeClientSecret ?
            <div className="external-tools-button-row">
              <span className="external-tools-action-tag">{t('externalTools:form.stored')}</span>
              <button type="button" className="external-tools-button" onClick={() => setReplaceClientSecret(true)}>{t('externalTools:form.replace')}</button>
              <button type="button" className="external-tools-button" onClick={() => setRemoveClientSecret(true)}>{t('externalTools:form.remove')}</button>
            </div> : <label className="external-tools-field">{t('externalTools:google.clientSecret')}
              <input type="password" value={clientSecret} disabled={busy} onChange={event => setClientSecret(event.target.value)} autoComplete="new-password" />
              <small>{t('externalTools:form.keyHelp')}</small>
            </label>}
        </details>}
        <FieldList rows={headers} setRows={setHeaders} prefix="header" stored={stored} busy={busy} />
      </> : <>
        <label className="external-tools-field">{t('externalTools:form.command')}
          <small>{t('externalTools:form.commandHelp')}</small>
          <input value={command} onChange={event => setCommand(event.target.value)} disabled={busy} aria-invalid={attempted && commandError} />
          {attempted && commandError && <span className="external-tools-field-error" role="alert">{t('externalTools:form.commandRequired')}</span>}
        </label>
        <label className="external-tools-field">{t('externalTools:form.arguments')}
          <small>{t('externalTools:form.argumentsHelp')}</small>
          <textarea value={argv} onChange={event => setArgv(event.target.value)} disabled={busy} rows={3} />
        </label>
        <FieldList rows={env} setRows={setEnv} prefix="env" stored={stored} busy={busy} />
      </>}
      {importedKeys.map(({ id, label }) => <label className="external-tools-field" key={id}>{label}
        <small>{t(stored[id]?.stored ? 'externalTools:import.replaceKey' : 'externalTools:form.keyHelp')}</small>
        <input type="password" autoComplete="new-password" value={importKeys[id] ?? ''} disabled={busy}
          onChange={event => setImportKeys(current => ({ ...current, [id]: event.target.value }))} />
      </label>)}
      {result?.health.status === 'connected' && <p className="external-tools-test-result" role="status">
        <Check size={14} aria-hidden="true" />
        {t('externalTools:form.tested', { actions: t('externalTools:detail.actionCount', { count: result.health.actionCount ?? 0 }) })}
      </p>}
      {result && result.health.status !== 'connected' && <p role="alert" className="external-tools-field-error">
        {result.health.reason ? messageText(result.health.reason) : t('externalTools:errors.testFailed')}
        {result.health.reason?.key === 'externalTools:health.oauthUnconfigured' &&
          <button className="external-tools-back" type="button" onClick={() => setRegistrationOpen(true)}>
            {t('externalTools:form.registeredClient')}
          </button>}
      </p>}
      {busy && kind === 'web' && signIn === 'browser' && <p role="status">{t('externalTools:gallery.waiting')}</p>}
      {failure && <p className="external-tools-field-error" role="alert">{failure}</p>}
      <div className="external-tools-button-row">
        <button type="button" className="external-tools-button" disabled={busy} onClick={() => void submit(false)}>
          {t(busy ? 'externalTools:health.connecting' : 'externalTools:form.test')}
        </button>
        <button type="submit" className="external-tools-button" data-primary disabled={busy}>
          {t(existing ? 'externalTools:form.save' : 'externalTools:form.add')}
        </button>
        <button type="button" className="external-tools-button" disabled={busy} onClick={onCancel}>{t('externalTools:form.cancel')}</button>
      </div>
    </form>
  )
}
