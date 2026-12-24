import { useMemo, useState } from 'react'
import { Check, Lock } from '@phosphor-icons/react'
import { BUILT_IN_TOOLS } from '../../shared/externalTools/builtIns'
import { parsePaste, type PastedTool } from '../../shared/externalTools/pasteParse'
import type { ToolRecord, ToolTestResult } from '../../shared/externalTools/types'
import { messageText } from '../../shared/i18n'
import { shownText } from '../../shared/i18n/messageError'
import { useT } from '../i18n'

const NO_TOOLS: PastedTool[] = []

export function PasteTool({ records, onAdded, onCancel, onBuiltIn }: {
  records: readonly ToolRecord[]
  onAdded: (id: string) => void
  onCancel: () => void
  onBuiltIn: (id: string) => void
}) {
  const t = useT()
  const [text, setText] = useState('')
  const [tests, setTests] = useState<ToolTestResult[]>([])
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const parsed = useMemo(() => text.trim() ? parsePaste(text) : undefined, [text])
  const tools = parsed && 'tools' in parsed ? parsed.tools : NO_TOOLS
  const drafts = useMemo(() => {
    const usedIds = new Set(records.map(tool => tool.id))
    return tools.flatMap(tool => {
      if (tool.builtIn) return []
      const base = tool.record.id
      let id = base, suffix = 2
      while (usedIds.has(id)) id = `${base}-${suffix++}`
      usedIds.add(id)
      return [{ ...tool, record: { ...tool.record, id } }]
    })
  }, [tools, records])
  const ready = drafts.length > 0 && drafts.length === tests.length && tests.every(result => result.health.status === 'connected')
  const nameConflict = drafts.some(draft => records.some(saved => saved.name.toLocaleLowerCase() === draft.record.name.toLocaleLowerCase()))

  async function testDrafts() {
    setBusy(true)
    setFailure('')
    try {
      setTests(await Promise.all(drafts.map(draft => window.electronAPI.externalTools.test(draft.record, draft.credentials))))
    } catch {
      setFailure(t('externalTools:errors.testFailed'))
    } finally {
      setBusy(false)
    }
  }
  async function add() {
    if (!ready || busy) return
    setBusy(true)
    setFailure('')
    try {
      const api = window.electronAPI.externalTools
      const added = await api.addDrafts(drafts.map((item, i) => ({
        record: { ...item.record, knownActions: tests[i].actions }, credentials: item.credentials,
      })))
      const last = added.at(-1)
      if (last) onAdded(last.id)
    } catch (error) {
      setFailure(error instanceof Error ? shownText(error.message) : t('externalTools:errors.saveFailed'))
    } finally {
      setBusy(false)
    }
  }

  function entry(tool: PastedTool) {
    const builtIn = BUILT_IN_TOOLS.find(item => item.id === tool.builtIn)
    const test = tests[drafts.findIndex(draft => draft.record.name === tool.record.name)]
    if (builtIn) return <div className="external-tools-test-result" key={tool.record.id}>
      <p>{t('externalTools:paste.builtIn', { tool: t(builtIn.name) })}</p>
      <button type="button" className="external-tools-button" onClick={() => onBuiltIn(builtIn.id)}>{t('externalTools:paste.useBuiltIn')}</button>
    </div>
    const kind = tool.record.kind === 'program' ? t('externalTools:kind.program') : t('externalTools:kind.web')
    const details = tool.record.kind === 'program' ? [tool.record.command, ...(tool.record.args ?? [])].join(' ') : tool.record.url
    return <div className="external-tools-paste-record" key={tool.record.id}>
      <dl>
        <dt>{t('externalTools:form.name')}</dt><dd>{tool.record.name}</dd>
        <dt>{t('externalTools:detail.runs')}</dt><dd>{tool.record.kind === 'program' ? t('externalTools:paste.programRun') : kind} <code>{details}</code></dd>
        {Object.keys(tool.credentials).length > 0 && <>
          <dt>{t('externalTools:form.secret')}</dt>
          <dd className="external-tools-paste-keys">
            {Object.keys(tool.credentials).map(key => <span className="external-tools-paste-chip" key={key}>
              <Lock size={12} /> {t('externalTools:paste.storedEncrypted', { name: key.slice(key.indexOf(':') + 1) })}
            </span>)}
          </dd>
        </>}
      </dl>
      {test?.health.status === 'connected' && <p className="external-tools-test-result" role="status">
        <Check size={14} aria-hidden="true" />
        {t('externalTools:form.tested', { actions: t('externalTools:detail.actionCount', { count: test.health.actionCount ?? 0 }) })}
        {test.actions?.length ? ` (${test.actions.map(action => action.name).join(', ')})` : null}
      </p>}
      {test && test.health.status !== 'connected' && <p className="external-tools-field-error" role="alert">
        {test.health.reason ? messageText(test.health.reason) : t('externalTools:errors.testFailed')}
      </p>}
    </div>
  }

  return (
    <div className="external-tools-paste">
      <label className="external-tools-field">{t('externalTools:paste.label')}
        <small>{t('externalTools:paste.help')}</small>
        <textarea value={text} disabled={busy} onChange={event => { setText(event.target.value); setTests([]); setFailure('') }}
          rows={12} spellCheck={false} autoComplete="off" aria-invalid={!!parsed && 'error' in parsed} />
        {parsed && 'error' in parsed && <span className="external-tools-field-error" role="alert">{messageText(parsed.error)}</span>}
      </label>
      {tools.length > 0 && <div className="external-tools-paste-summary">
        <h3 className="external-tools-section-label">{t('externalTools:paste.found')}</h3>
        {tools.map(entry)}
        {nameConflict && <p className="external-tools-field-error" role="alert">{t('externalTools:form.duplicateName')}</p>}
        {failure && <p className="external-tools-field-error" role="alert">{failure}</p>}
        <div className="external-tools-button-row">
          {!!drafts.length && <>
            <button type="button" className="external-tools-button" disabled={busy || nameConflict} onClick={() => void testDrafts()}>
              {t(busy ? 'externalTools:form.testing' : 'externalTools:form.test')}
            </button>
            <button type="button" className="external-tools-button" data-primary disabled={busy || !ready || nameConflict} onClick={() => void add()}>
              {drafts.length === 1 ? t('externalTools:paste.add', { name: drafts[0].record.name })
                : t('externalTools:paste.addMany', { count: drafts.length })}
            </button>
          </>}
          <button type="button" className="external-tools-button" disabled={busy} onClick={onCancel}>{t('externalTools:form.cancel')}</button>
        </div>
      </div>}
    </div>
  )
}
