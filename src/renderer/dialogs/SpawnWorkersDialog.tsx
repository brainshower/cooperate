import { Tooltip } from '../ui/Tooltip'
import { toModelOption } from '../../shared/modelOption'
import { t } from '../../shared/i18n'
import { shownText } from '../../shared/i18n/messageError'
import { failureText } from '../shared/operationError'
import React, { useEffect, useRef, useState } from 'react'
import type { HumanSpawnOptions, WorkerSpec } from '../../shared/teams'
import type { BoardSnapshot } from '../../shared/boards'
import { Modal } from '../ui/Modal'
import { AnchoredModelPicker, ModelLabel } from '../../agent/renderer/ModelPicker'
import { getActivePanelId } from '../lib/activePanel'

export interface SpawnForm {
  goal: string; role: string; persona: string; count: number; mode: 'task' | 'cards' | 'board'
  task: string; cardIds: string[]; board: string; model: string
  host: 'pi' | 'terminal'; lifetime: 'one-shot' | 'persistent'
}
export function workerSpecFromForm(form: SpawnForm): WorkerSpec {
  if (!form.role) throw new Error(t('dialogs:spawnWorkers.errors.role'))
  if (!Number.isInteger(form.count) || form.count < 1 || form.count > 8) throw new Error(t('dialogs:spawnWorkers.errors.count'))
  if (!form.model) throw new Error(t('dialogs:spawnWorkers.errors.model'))
  if (form.mode === 'task' && !form.task.trim()) throw new Error(t('dialogs:spawnWorkers.errors.task'))
  if (form.mode === 'cards' && form.cardIds.length < form.count) throw new Error(t('dialogs:spawnWorkers.errors.cards'))
  if (form.mode === 'board' && !form.board) throw new Error(t('dialogs:spawnWorkers.errors.board'))
  const goal = form.goal?.trim() ?? ''
  if (!goal || [...goal].length > 110) throw new Error(t('dialogs:spawnWorkers.errors.goal'))
  return { goal, role: form.role, ...(form.persona.trim() ? { persona: form.persona.trim() } : {}), model: form.model,
    host: form.host, lifetime: form.mode === 'board' ? 'persistent' : form.lifetime,
    ...(form.mode === 'task' ? { task: form.task.trim() } : form.mode === 'cards' ? { cardIds: form.cardIds } : { board: form.board }) }
}
const initial: SpawnForm = { goal: '', role: '', persona: '', count: 1, mode: 'task', task: '', cardIds: [], board: '', model: '', host: 'pi', lifetime: 'one-shot' }
const inputClass = 'w-full rounded border border-[var(--border)] bg-[var(--surface-2)] p-2 text-sm'

/** `panelId` places the workers beside that window; without it, beside the active one. */
export function SpawnWorkersDialog({ workspaceId, panelId, onClose }: { workspaceId: string; panelId?: string; onClose(): void }) {
  const [options, setOptions] = useState<HumanSpawnOptions>()
  const [boards, setBoards] = useState<BoardSnapshot[]>([])
  const [form, setForm] = useState(initial)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [picker, setPicker] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const update = <K extends keyof SpawnForm>(key: K, value: SpawnForm[K]) => setForm(current => ({ ...current, [key]: value }))
  useEffect(() => {
    let active = true
    void window.electronAPI.teamSpawnOptions({ workspaceId }).then(async next => {
      if (!active) return
      setOptions(next)
      if (!next.models.length) setError(t('dialogs:spawnWorkers.noProvider'))
      // A joined workspace's boards aren't read here: Cards and Board are off (Always-On Server GAP-075).
      if (next.joined) return
      // A local workspace: a board read that fails says why; the roles, models and Task stay usable.
      try {
        const state = await window.electronAPI.boardState({ workspaceId, forDisplay: true })
        if (active) setBoards(state.boards.filter(snapshot => !snapshot.board.archived_at))
      } catch (error) { if (active && next.models.length) setError(shownText(error instanceof Error ? error.message : String(error))) }
    }).catch(error => { if (active) setError(shownText(error instanceof Error ? error.message : String(error))) })
    return () => { active = false }
  }, [workspaceId])
  const chooseRole = (name: string) => {
    const role = options?.roles.find(role => role.name === name)
    const first = options?.models[0]
    setForm(current => ({ ...current, role: name, host: role?.host ?? 'pi', lifetime: role?.lifetime ?? 'one-shot',
      model: role?.model ?? options?.defaultModel ?? (first ? `${first.provider}/${first.id}` : '') }))
  }
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    try {
      const spec = workerSpecFromForm(form)
      setError(''); setBusy(true)
      const result = await window.electronAPI.teamSpawn({ workspaceId, panelId: panelId ?? getActivePanelId() ?? undefined, count: form.count, spec })
      if (!result.ok) { setError(failureText(result, result.message)); return }
      onClose()
    } catch (error) { setError(shownText(error instanceof Error ? error.message : String(error))) }
    finally { setBusy(false) }
  }
  const boardsOff = options?.joined === true
  const models = (options?.models ?? []).map(toModelOption)
  const selectedOption = models.find(model => `${model.provider}/${model.model}` === form.model)
  const modelLabel = models.length ? t('agent:composer.model.pick') : t('agent:modelPicker.connectModel')
  const slash = form.model.indexOf('/')
  const selectedModel = slash > 0 ? { provider: form.model.slice(0, slash), model: form.model.slice(slash + 1) } : null
  return <Modal title={t('dialogs:spawnWorkers.title')} onClose={() => { if (!busy) onClose() }} dismissable={!busy} width={540}>
    <form onSubmit={submit} className="space-y-3 p-4" aria-label={t('dialogs:spawnWorkers.formLabel')}>
      <div className="flex gap-3">
        <label className="flex-1 text-xs">{t('dialogs:spawnWorkers.role')}<select aria-label={t('dialogs:spawnWorkers.role')} className={inputClass} value={form.role} onChange={event => chooseRole(event.target.value)} disabled={busy}>
          <option value="">{t('dialogs:spawnWorkers.rolePlaceholder')}</option>{options?.roles.map(role => <option key={role.name} value={role.name}>{role.name}</option>)}
        </select></label>
        <label className="w-24 text-xs">{t('dialogs:spawnWorkers.count')}<input aria-label={t('dialogs:spawnWorkers.count')} type="number" min={1} max={8} className={inputClass} value={form.count} onChange={event => update('count', Number(event.target.value))} disabled={busy} /></label>
      </div>
      <label className="block text-xs">{t('dialogs:spawnWorkers.goal')}<input aria-label={t('dialogs:spawnWorkers.goal')} className={inputClass} value={form.goal} onChange={event => update('goal', [...event.target.value].slice(0, 110).join(''))} disabled={busy} placeholder={t('dialogs:spawnWorkers.goalPlaceholder')} /></label>
      <label className="block text-xs">{t('dialogs:spawnWorkers.persona')}<textarea aria-label={t('dialogs:spawnWorkers.personaLabel')} className={inputClass} rows={2} placeholder={t('dialogs:spawnWorkers.personaPlaceholder')} value={form.persona} onChange={event => update('persona', event.target.value)} disabled={busy} /></label>
      <label className="block text-xs">{t('dialogs:spawnWorkers.workFrom')}<select aria-label={t('dialogs:spawnWorkers.workFrom')} className={inputClass} value={form.mode} onChange={event => update('mode', event.target.value as SpawnForm['mode'])} disabled={busy}><option value="task">{t('dialogs:spawnWorkers.mode.task')}</option><option value="cards" disabled={boardsOff}>{t('dialogs:spawnWorkers.mode.cards')}</option><option value="board" disabled={boardsOff}>{t('dialogs:spawnWorkers.mode.board')}</option></select></label>
      {boardsOff && <p data-testid="boards-local-only" className="text-xs text-muted">{t('dialogs:spawnWorkers.boardsLocalOnly')}</p>}
      {form.mode === 'task' && <textarea aria-label={t('dialogs:spawnWorkers.taskLabel')} className={inputClass} rows={3} placeholder={t('dialogs:spawnWorkers.taskPlaceholder')} value={form.task} onChange={event => update('task', event.target.value)} disabled={busy} />}
      {form.mode === 'cards' && <fieldset className="max-h-36 overflow-auto rounded border border-[var(--border)] p-2"><legend className="text-xs">{t('dialogs:spawnWorkers.cardsLegend')}</legend>
        {boards.flatMap(snapshot => snapshot.columns.flatMap(column => column.cards.map(card => <label className="flex gap-2 py-1 text-xs" key={card.id}><input type="checkbox" checked={form.cardIds.includes(card.id)} onChange={event => update('cardIds', event.target.checked ? [...form.cardIds, card.id] : form.cardIds.filter(id => id !== card.id))} disabled={busy} />{t('dialogs:spawnWorkers.cardOption', { board: snapshot.board.name, card: card.title })}</label>)))}
      </fieldset>}
      {form.mode === 'board' && <select aria-label={t('dialogs:spawnWorkers.boardLabel')} className={inputClass} value={form.board} onChange={event => update('board', event.target.value)} disabled={busy}><option value="">{t('dialogs:spawnWorkers.boardPlaceholder')}</option>{boards.map(snapshot => <option key={snapshot.board.id} value={snapshot.board.id}>{snapshot.board.name}</option>)}</select>}
      <div className="relative"><label className="block text-xs">{t('dialogs:spawnWorkers.model')}</label>
        <Tooltip label={t('dialogs:spawnWorkers.model')}>
          <button
            type="button"
            ref={trigger}
            aria-label={t('dialogs:spawnWorkers.modelButton', { model: selectedOption?.label ?? modelLabel })}
            className={`${inputClass} text-left text-primary`}
            disabled={busy}
            onClick={() => setPicker(value => !value)}
          ><ModelLabel model={selectedOption} fallback={modelLabel}/></button>
        </Tooltip>
        {picker && options && <AnchoredModelPicker
          maxHeight={256}
          models={models}
          selected={selectedModel}
          onPick={model => { update('model', `${model.provider}/${model.model}`); setPicker(false) }}
          onClose={() => setPicker(false)}
          triggerRef={trigger}
          className="w-full"
        />}
      </div>
      <div className="flex gap-3"><label className="flex-1 text-xs">{t('dialogs:spawnWorkers.host')}<select aria-label={t('dialogs:spawnWorkers.host')} className={inputClass} value={form.host} onChange={event => update('host', event.target.value as SpawnForm['host'])} disabled={busy}><option value="pi">{t('agent:name')}</option><option value="terminal">{t('dialogs:spawnWorkers.hostTerminal')}</option></select></label>
        <label className="flex-1 text-xs">{t('dialogs:spawnWorkers.lifetime')}<select aria-label={t('dialogs:spawnWorkers.lifetime')} className={inputClass} value={form.mode === 'board' ? 'persistent' : form.lifetime} onChange={event => update('lifetime', event.target.value as SpawnForm['lifetime'])} disabled={busy || form.mode === 'board'}><option value="one-shot">{t('dialogs:spawnWorkers.lifetimeOneShot')}</option><option value="persistent">{t('dialogs:spawnWorkers.lifetimePersistent')}</option></select></label></div>
      {form.role && <p data-testid="composed-team" className="rounded bg-[var(--surface-2)] p-2 text-sm">{t('dialogs:spawnWorkers.composed', { count: form.count, role: form.role, model: form.model || t('dialogs:spawnWorkers.modelRequired') })}</p>}
      {error && <p role="alert" className="text-sm text-status-failed">{error}</p>}
      <div className="flex justify-end gap-2"><button type="button" onClick={onClose} disabled={busy} className="rounded px-3 py-2 text-sm">{t('dialogs:spawnWorkers.cancel')}</button><button type="submit" disabled={busy || !options?.models.length} className="rounded contrast-fill [--contrast-fill:var(--focus-blue)] px-3 py-2 text-sm disabled:opacity-50">{busy ? t('dialogs:spawnWorkers.spawning') : t('dialogs:spawnWorkers.submit')}</button></div>
    </form>
  </Modal>
}
