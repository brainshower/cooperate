import { ExternalToolMark } from '../ui/ExternalToolMark'
import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { CaretDown, CaretRight, DotsThree } from '@phosphor-icons/react'
import type { Interrupt } from '../../shared/types'
import type { ToolApproval, ToolApprovalAnswer } from '../../shared/externalTools/types'
import { useT } from '../i18n'
import { useAppStore } from '../stores/appStore'
import { reviewDrafts, type ReviewDraft } from '../interrupts/answerSessions'
import { whatDiffers } from './whatDiffers'
import { reviewSchema, type ReviewField, type ReviewGroup } from './reviewSchema'
import { useJoinedServer } from '../lib/joinedServer'

const GROUPS = ['goesTo', 'content', 'attachments', 'details'] as const

function display(value: unknown): string {
  if (value === undefined || value === null) return ''
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

function href(value: unknown) {
  const url = typeof value === 'string' ? URL.parse(value) : null
  return url && ['https:', 'http:'].includes(url.protocol) ? url.href : undefined
}

export function ReviewBody({ record, approval, onClose }: { record: Interrupt; approval: ToolApproval; onClose: () => void }) {
  const t = useT()
  // On a joined screen the server answers a journal run and reads its own journal (REQ-064 AC7).
  const server = useJoinedServer(record.workspaceId)
  const journal = approval.variant === 'journal'
  const [draft, setDraft] = useState<ReviewDraft>(() => reviewDrafts.get(record.id) ?? {
    opened: [approval.items[0].id], dropped: [], edits: {}, list: false,
  })
  const batch = approval.items.length > 1
  const live = approval.items.filter(item => !draft.dropped.includes(item.id))
  const stepBar = live.length > 1
  const original = live.find(item => item.id === draft.itemId) ?? live[0] ?? approval.items[0]
  const values = draft.edits[original.id] ?? original.args
  const setValues = (next: Record<string, unknown>) => setDraft(previous => ({
    ...previous, edits: { ...previous.edits, [original.id]: next },
  }))
  useEffect(() => {
    if (batch) reviewDrafts.set(record.id, draft)
  }, [record.id, batch, draft])
  const [editing, setEditing] = useState<ReviewGroup>()
  const [snapshot, setSnapshot] = useState(original.args)
  const [invalidText, setInvalidText] = useState<Record<string, string>>({})
  const [folds, setFolds] = useState({ details: journal, exact: approval.catchAll })
  const [menu, setMenu] = useState(false)
  const [busy, setBusy] = useState(false)
  const [fileError, setFileError] = useState(false)
  const [failure, setFailure] = useState(false)
  const panelName = useAppStore(state => state.workspaces.find(w => w.id === record.workspaceId)?.panels[record.surfaceId ?? record.askerPanelId ?? '']?.title)
  const windowName = approval.callerKind === 'terminal' ? record.actor.displayName : panelName ?? record.actor.displayName
  const layout = useMemo(() => reviewSchema({ ...approval, items: [original] }, values), [approval, original, values])
  const [validated, setValidated] = useState<{ values: Record<string, unknown>; error?: string }>()
  useEffect(() => {
    if (journal) return
    let active = true
    void window.electronAPI.interruptValidateTool(record.id, values, original.id)
      .then(error => { if (active) setValidated({ values, error }) }, () => { if (active) setValidated({ values, error: '$schema' }) })
    return () => { active = false }
  }, [record.id, original.id, values, journal])
  const validating = !journal && validated?.values !== values
  const error = validating ? undefined : validated?.error
  const invalid = Object.keys(invalidText)
  for (const field of Object.values(layout.groups).flat()) {
    if (error?.includes('/' + field.key) || error?.includes("'" + field.key + "'")) invalid.push(field.key)
  }
  const invalidCount = new Set(invalid).size || Number(!!error)
  const changed = JSON.stringify(values) !== JSON.stringify(original.args)
  const action = journal ? t('externalTools:journal.action') : layout.gmail ? t('externalTools:review.sendEmail') : approval.action.replace(/[_-]/g, ' ')
  const opened = live.filter(item => draft.opened.includes(item.id)).length
  const differs = useMemo(() => whatDiffers(live.map(item => draft.edits[item.id] ?? item.args)), [live, draft.edits])
  const request = stepBar ? t(layout.gmail ? 'externalTools:review.batchGmail' : 'externalTools:review.batchRequest', {
    name: windowName, count: live.length, action,
  }) : layout.gmail ? t('externalTools:review.wantsGmail', { name: windowName })
    : t('externalTools:review.wantsAction', { name: windowName, action })

  function openItem(id: string, drop?: string) {
    setEditing(undefined)
    setInvalidText({})
    setFileError(false)
    setDraft(previous => ({
      ...previous, itemId: id, list: false, opened: [...new Set([...previous.opened, id])],
      dropped: drop ? [...previous.dropped, drop] : previous.dropped,
    }))
  }

  function step(delta: number) {
    if (editing) return
    const index = live.indexOf(original)
    const next = live[(index + delta + live.length) % live.length]
    if (next) openItem(next.id)
  }

  async function respond(resolution: 'accept' | 'decline' | 'cancel', choice?: ToolApprovalAnswer['choice']) {
    if (busy || (resolution === 'accept' && (validating || invalidCount))) return
    setBusy(true)
    setFailure(false)
    try {
      await window.electronAPI.interruptRespond({ id: record.id, resolution, ...(choice ? {
        answer: { toolApproval: { choice, ...(batch ? { items: approval.items.map(item => {
          const edit = draft.edits[item.id]
          return { id: item.id, ...(draft.dropped.includes(item.id) ? { dropped: true }
            : edit && JSON.stringify(edit) !== JSON.stringify(item.args) ? { args: edit } : {}) }
        }) } : changed ? { args: values } : {}) } },
      } : {}) })
      onClose()
    } catch {
      setFailure(true)
      setBusy(false)
    }
  }

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (menu) setMenu(false)
        else onClose()
      } else if (stepBar && !editing && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
        && !(event.target instanceof HTMLElement && event.target.closest('input, select, textarea, [contenteditable=true]'))) {
        event.preventDefault()
        event.stopImmediatePropagation()
        step(event.key === 'ArrowLeft' ? -1 : 1)
      } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        event.stopImmediatePropagation()
        void respond('accept', 'allow-once')
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })

  function change(field: ReviewField, text: string) {
    try {
      const value = field.type === 'json' || field.type === 'enum' ? JSON.parse(text)
        : field.type === 'number' ? text === '' ? undefined : Number(text)
        : field.type === 'boolean' ? text === 'true' : text
      setValues({ ...values, [field.key]: value })
      setInvalidText(previous => {
        const next = { ...previous }
        delete next[field.key]
        return next
      })
    } catch {
      setInvalidText(previous => ({ ...previous, [field.key]: text }))
    }
  }

  function editor(field: ReviewField) {
    const value = values[field.key]
    const text = invalidText[field.key] ?? display(value)
    const props = { 'aria-label': field.title, 'aria-invalid': invalid.includes(field.key),
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => change(field, event.target.value) }
    if (field.type === 'boolean') return <select {...props} value={String(value)}>
      <option value="true">{t('externalTools:review.yes')}</option><option value="false">{t('externalTools:review.no')}</option>
    </select>
    if (field.type === 'enum') return <select {...props} value={JSON.stringify(value)}>
      {field.choices?.map(choice => <option key={JSON.stringify(choice)} value={JSON.stringify(choice)}>{display(choice)}</option>)}
    </select>
    if (field.type === 'json' || field.group === 'content' && field.key !== 'subject') return <textarea {...props} className={field.type === 'json' ? 'review-json' : undefined} value={text} rows={5} />
    return <input {...props} type={field.type === 'uri' ? 'url' : field.type === 'string' ? 'text' : field.type} value={text} />
  }

  function fieldValue(field: ReviewField) {
    const value = values[field.key]
    if (field.group === 'attachments') {
      return (Array.isArray(value) ? value : [value]).map((entry, index) => {
        const url = href(entry)
        return url ? <button type="button" className="review-link" key={index} onClick={() => window.electronAPI.openExternalUrl(url)}>{display(entry)}</button>
          : typeof entry === 'string' && field.type !== 'file' && entry ? <button key={index} type="button" className="review-link"
            onClick={() => { void window.electronAPI.shellOpenPath(entry, record.workspaceId, true) }}>{entry}</button>
            : field.type === 'file' ? <button key={index} className="review-link" type="button"
              onClick={() => {
                setFileError(false)
                void window.electronAPI.interruptOpenToolFile(record.id, field.key, index, original.id).then(opened => setFileError(!opened), () => setFileError(true))
              }}>{t('externalTools:review.binary')}</button>
              : <span key={index}>{display(entry)}</span>
      })
    }
    if (field.group === 'goesTo' && (typeof value === 'string' || Array.isArray(value) && value.every(item => typeof item === 'string'))) {
      return <div className="review-chips">{(Array.isArray(value) ? value : [value]).map((item, i) => <span key={i}>{item}</span>)}</div>
    }
    if (field.type === 'boolean') return t(value ? 'externalTools:review.yes' : 'externalTools:review.no')
    return field.type === 'json' ? <pre className="review-json">{display(value)}</pre> : display(value)
  }

  function group(group: ReviewGroup) {
    const fields = layout.groups[group]
    if (!fields.length) return null
    const open = group !== 'details' || folds.details
    const editable = !journal && group !== 'attachments'
    const isEditing = editing === group
    const edited = fields.some(field => JSON.stringify(values[field.key]) !== JSON.stringify(original.args[field.key]))
    const name = group === 'content' && layout.gmail ? 'message' : group
    const heading = t(`externalTools:review.groups.${name}`)
    return <section key={group} className="review-group" data-review-group={group}>
      <div className="review-group-head">
        {group === 'details' ? <button type="button" aria-expanded={open} onClick={() => setFolds({ ...folds, details: !open })}>
          {open ? <CaretDown size={10} /> : <CaretRight size={10} />}{heading}
        </button> : <h4>{heading}</h4>}
        {edited && !isEditing && <span className="review-edited">{t('externalTools:review.edited')}</span>}
        {editable && open && <div className="review-group-actions">
          {isEditing ? <>
            <button type="button" className="review-link" onClick={() => { setValues(snapshot); setInvalidText({}); setEditing(undefined) }}>{t('externalTools:review.cancel')}</button>
            <button type="button" className="review-link" disabled={Object.keys(invalidText).length > 0} onClick={() => setEditing(undefined)}>{t('externalTools:review.done')}</button>
          </> : <button type="button" className="review-link" disabled={!!editing} onClick={() => { setSnapshot(values); setEditing(group) }}>{t('externalTools:review.edit')}</button>}
        </div>}
      </div>
      {open && <dl className="review-fields">
        {fields.map(field => <div className="review-field" key={field.key}>
          <dt>{journal ? t(`externalTools:journal.fields.${field.key as 'command' | 'folders' | 'filters'}`) : field.title}</dt>
          <dd>{isEditing ? editor(field) : differs.includes(field.key) ? <div className="review-difference">{fieldValue(field)}</div> : fieldValue(field)}
            {invalid.includes(field.key) && <p role="alert" className="review-error">{t(field.type === 'email'
              ? 'externalTools:review.emailError' : 'externalTools:review.fieldError', { service: approval.service })}</p>}
          </dd>
        </div>)}
      </dl>}
    </section>
  }

  return <div className="tool-review" data-tool-review={record.id} data-gmail={layout.gmail || undefined} style={{ '--review-accent': record.actor.color } as CSSProperties}>
    <header data-slideout-header className="review-header">
      <span className="review-dot" aria-hidden="true" /><ExternalToolMark {...approval} /><span className="review-request">{request}</span>
      {stepBar && <span className="review-progress-label">{t('externalTools:review.openedCount', { opened, count: live.length })}</span>}
    </header>
    {stepBar && <>
      <progress className="review-progress" max={live.length} value={opened} aria-label={t('externalTools:review.openedCount', { opened, count: live.length })} />
      <div className="review-stepbar">
        <button type="button" aria-label={t('externalTools:review.previous')} disabled={!!editing} onClick={() => step(-1)}>←</button>
        <div><strong>{itemTitle(original, approval.action)}</strong><span>
          {t(layout.gmail ? 'externalTools:review.emailStep' : 'externalTools:review.callStep', { index: live.indexOf(original) + 1, count: live.length })}
          {changed && ` · ${t('externalTools:review.edited')}`}
        </span></div>
        <button type="button" aria-label={t('externalTools:review.next')} disabled={!!editing} onClick={() => step(1)}>→</button>
      </div>
      <button type="button" className="review-link review-see-all" disabled={!!editing} onClick={() => setDraft({ ...draft, list: !draft.list })}>
        {t(draft.list ? layout.gmail ? 'externalTools:review.backEmail' : 'externalTools:review.backCall' : 'externalTools:review.seeAll', { count: live.length })}
      </button>
    </>}
    <div data-slideout-body className="review-body">
      {draft.list && batch ? <div className="review-batch-list">
        {!!differs.length && <section>
          <h4>{t('externalTools:review.whatDiffers')}</h4>
          <div className="review-differences">{differs.map(field => <span key={field}>{Object.values(layout.groups).flat().find(entry => entry.key === field)?.title ?? field}</span>)}</div>
        </section>}
        <section>
          <h4>{t(layout.gmail ? 'externalTools:review.allEmails' : 'externalTools:review.allCalls')}</h4>
          {live.map(item => {
            const seen = draft.opened.includes(item.id)
            const edited = draft.edits[item.id] && JSON.stringify(draft.edits[item.id]) !== JSON.stringify(item.args)
            return <button key={item.id} type="button" className="review-batch-item" onClick={() => openItem(item.id)}>
              <span data-opened={seen} aria-hidden="true">{seen ? t('externalTools:review.openedMark') : t('externalTools:review.unopenedMark')}</span><strong>{itemTitle(item, approval.action)}</strong>
              <small>{t(edited ? 'externalTools:review.edited' : seen ? 'externalTools:review.opened' : 'externalTools:review.open')}</small>
            </button>
          })}
        </section>
      </div> : <>
      <h3>{approval.service} · {action}</h3>
      <p className="review-explainer">{t(journal ? server ? 'externalTools:journal.explainerServer' : 'externalTools:journal.explainer' : 'externalTools:review.explainer', { service: approval.service, server })}</p>
      {!approval.catchAll && GROUPS.map(group)}
      {!journal && changed && <button className="review-link review-undo" type="button" onClick={() => { setValues(original.args); setInvalidText({}); setEditing(undefined) }}>{t('externalTools:review.undo')}</button>}
      <section className="review-group">
        <button type="button" className="review-group-head review-exact" aria-expanded={folds.exact} onClick={() => setFolds({ ...folds, exact: !folds.exact })}>
          {folds.exact ? <CaretDown size={10} /> : <CaretRight size={10} />}
          {t(journal ? 'externalTools:journal.exact' : 'externalTools:review.exact')}<small>{t('externalTools:review.json')}</small>
        </button>
        {folds.exact && <pre className="review-json review-fields">{JSON.stringify(values, null, 2)}</pre>}
      </section>
      {approval.catchAll && <p className="review-limit">{t('externalTools:review.catchAll')}</p>}
      {!!layout.unnamed.length && <p className="review-limit">{t('externalTools:review.unnamed', { ids: layout.unnamed.join(', '), count: layout.unnamed.length })}</p>}
      {fileError && <p role="alert" className="review-error review-limit">{t('externalTools:review.fileError')}</p>}
      {batch && <button type="button" className="review-drop" disabled={busy} onClick={() => {
        if (live.length === 1) void respond('decline')
        else openItem(live[(live.indexOf(original) + 1) % live.length].id, original.id)
      }}>{t('externalTools:review.drop')}</button>}
      </>}
      {failure && <p role="alert" className="review-error review-limit">{t('externalTools:review.saveError')}</p>}
    </div>
    <footer className="review-footer" data-slideout-footer>
      <span className={invalidCount ? 'review-error' : 'review-shortcut'}>{invalidCount
        ? t('externalTools:review.validation', { count: invalidCount })
        : batch ? t(opened === live.length ? 'externalTools:review.allOpened' : 'externalTools:review.unopened', { count: live.length - opened })
          : t('externalTools:review.shortcut')}</span>
      <button type="button" className="review-more" aria-label={t('externalTools:review.more')} aria-expanded={menu} aria-haspopup="menu"
        onClick={() => setMenu(!menu)}><DotsThree size={16} weight="bold" /></button>
      {menu && <div role="menu" className="review-menu" data-browser-occluder>
        <button type="button" role="menuitem" disabled={validating || !!invalidCount || busy} onClick={() => void respond('accept', 'allow-turn')}>{t('externalTools:review.allowTurn')}</button>
        <p>{t(journal ? 'externalTools:journal.allowTurnHelp' : 'externalTools:review.allowTurnHelp')}</p>
        <button type="button" role="menuitem" disabled={busy} onClick={() => void respond('cancel')}>{t('externalTools:review.skip')}</button>
        <p>{t(journal ? 'externalTools:journal.skipHelp' : 'externalTools:review.skipHelp', { name: windowName })}</p>
      </div>}
      <button type="button" className="review-secondary" disabled={busy} onClick={() => void respond('decline')}>{t(journal ? 'externalTools:journal.deny' : batch ? 'externalTools:review.denyBatch' : 'externalTools:review.deny')}</button>
      <button type="button" className="contrast-fill review-primary" disabled={validating || !!invalidCount || busy} onClick={() => void respond('accept', 'allow-once')}>{t(stepBar ? 'externalTools:review.allowBatch' : changed ? 'externalTools:review.allowEdits' : 'externalTools:review.allow', { count: live.length })}</button>
    </footer>
  </div>
}

function itemTitle(item: ToolApproval['items'][number], action: string) {
  const target = item.args.to ?? item.args.recipient ?? item.args.recipients
  const recipient = typeof target === 'string' ? target : Array.isArray(target) && target.every(value => typeof value === 'string') ? target.join(', ') : undefined
  return recipient || item.summary || action.replace(/[_-]/g, ' ')
}
