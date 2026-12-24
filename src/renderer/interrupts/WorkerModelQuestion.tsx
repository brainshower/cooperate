import { useRef, useState } from 'react'
import type { InterruptQuestion } from '../../shared/types'
import { toModelOption } from '../../shared/modelOption'
import { ModelLabel, ModelPickerDropdown } from '../../agent/renderer/ModelPicker'
import { useT } from '../i18n'

/** A glyph, not text. */
const CARET = '▾'

export function WorkerModelQuestion({ question, value, onChange }: { question: InterruptQuestion; value?: string; onChange(value?: string): void }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const models = (question.modelPicker ?? []).map(toModelOption)
  const selected = models.find(model => `${model.provider}/${model.model}` === value) ?? null
  return <div className="relative">
    <button
      ref={triggerRef}
      type="button"
      data-worker-model-picker
      className="flex w-full items-center gap-2 rounded-[7px] border border-strong bg-surface-0 px-[10px] text-left text-[12.5px]"
      style={{ height: 30 }}
      onClick={() => setOpen(current => !current)}
    >
      <ModelLabel model={selected??undefined} fallback={t('context:interrupts.workerModel.choose')}/>
      <span className="ml-auto whitespace-nowrap text-[11px] text-muted">
        {value === question.suggestedModel ? t('context:interrupts.workerModel.suggested') : CARET}
      </span>
    </button>
    {open && <div><button type="button" className="mt-1 text-xs text-muted" onClick={() => { onChange(undefined); setOpen(false) }}>{t('context:interrupts.workerModel.clear')}</button><ModelPickerDropdown triggerRef={triggerRef} models={models} selected={selected} allowNone noneLabel={t('context:interrupts.workerModel.firstAvailable')}
      className="w-full max-h-[260px]" style={{position:'relative'}} onClose={() => setOpen(false)}
      onPick={model => { const pick = model ?? models[0]; onChange(pick ? `${pick.provider}/${pick.model}` : undefined); setOpen(false) }} /></div>}
  </div>
}
