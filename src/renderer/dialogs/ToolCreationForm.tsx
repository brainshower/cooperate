import { useState, type FormEvent, type ReactNode } from 'react'
import { DESCRIPTION_MAX } from '../../shared/descriptions'
import { useT } from '../i18n'
import { btn, inputCls } from '../ui/Modal'

type CreationFields = { name: string; description?: string }
const fieldLabel = 'flex flex-col gap-1 text-[12px] font-medium text-secondary'

export function ToolCreationForm({ tool, onCreate, onCancel, children }: {
  tool: 'board' | 'map'
  onCreate: (fields: CreationFields) => Promise<void>
  onCancel: () => void
  children?: ReactNode
}) {
  const t = useT()
  const prefix = tool === 'board' ? 'boards:newBoard' : 'boards:map.newMap'
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const trimmedName = name.trim()

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!trimmedName || busy) return
    setBusy(true)
    setError('')
    const purpose = description.trim()
    try {
      await onCreate({ name: trimmedName, ...(purpose ? { description: purpose } : {}) })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form aria-label={t(`${prefix}.label`)} className="flex flex-col gap-4 p-5" onSubmit={submit}>
      <label className={fieldLabel}>
        {t(`${prefix}.name.label`)}
        <input autoFocus required aria-label={t(`${prefix}.name.ariaLabel`)} className={inputCls}
          value={name} onChange={event => setName(event.target.value)} />
      </label>
      <label className={fieldLabel}>
        <span>
          {t('boards:toolCreation.description')} <span className="font-normal">{t('boards:toolCreation.optional')}</span>
        </span>
        <textarea data-testid="tool-creation-description" aria-label={t(`${prefix}.description.ariaLabel`)}
          placeholder={t('boards:toolCreation.descriptionPlaceholder')} className={`${inputCls} resize-y font-normal`}
          rows={4} maxLength={DESCRIPTION_MAX} value={description} onChange={event => setDescription(event.target.value)} />
      </label>
      {children}
      {error && <p role="alert" className="break-words text-[12px] text-status-failed">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={btn.secondary} onClick={onCancel}>{t('common:actions.cancel')}</button>
        <button type="submit" className={btn.primary} disabled={busy || !trimmedName}>
          {busy ? t('boards:toolCreation.creating') : t(`${prefix}.create`)}
        </button>
      </div>
    </form>
  )
}
