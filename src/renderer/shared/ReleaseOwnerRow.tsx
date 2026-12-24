import { useEffect, useState } from 'react'
import Caret from './Caret'
import PanelButton from './PanelButton'
import type { HumanSpawnOptions } from '../../shared/teams'
import { useT } from '../i18n'
import { shownText } from '../../shared/i18n/messageError'

/** Only mounted when release reports that its former owner cannot be resumed. */
export default function ReleaseOwnerRow({ workspaceId, onSend, onCancel, surface = 'map' }: {
  surface?: 'map' | 'board'; workspaceId: string; onSend: (role: string, model: string) => void; onCancel: () => void
}) {
  const t = useT()
  const [options, setOptions] = useState<HumanSpawnOptions>()
  const [role, setRole] = useState('')
  const [model, setModel] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void window.electronAPI.teamSpawnOptions({ workspaceId }).then(value => { if (active) { setOptions(value); const role = value.roles.find(item => item.host === 'pi') ?? value.roles[0]; setRole(role?.name ?? ''); setModel(role?.model ?? value.defaultModel ?? '') } }).catch(reason => { if (active) setError(shownText(String(reason))) })
    return () => { active = false }
  }, [workspaceId])
  return <form aria-label={t('boards:shared.releaseOwner.label')} className="flex shrink-0 flex-wrap items-center gap-2 border-t border-subtle bg-surface-1 p-2 text-xs" onSubmit={event => { event.preventDefault(); if (role && model) onSend(role, model) }} onKeyDown={event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCancel() }
  }}>
    <span className="max-w-[240px] text-[10.5px] leading-[1.5] text-secondary">{surface === 'map' ? t('boards:shared.releaseOwner.intro.map') : t('boards:shared.releaseOwner.intro.board')}</span>
    <label className="flex min-w-[140px] flex-1 flex-col gap-1"><span className="text-[9px] tracking-[0.07em] text-muted">{t('boards:shared.releaseOwner.role.heading')}</span><span className="relative"><select className="w-full appearance-none rounded-[6px] border border-strong bg-surface-2 px-2 py-1 pr-7 text-[10.5px] text-primary" aria-label={t('boards:shared.releaseOwner.role.label')} value={role} onChange={event => { setRole(event.target.value); setModel(options?.roles.find(item => item.name === event.target.value)?.model ?? options?.defaultModel ?? '') }}>{!role && <option value="">{t('boards:shared.releaseOwner.role.choose')}</option>}{options?.roles.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}</select><Caret className="pointer-events-none absolute right-2 top-2 text-muted" direction="down" size={8} /></span></label>
    <label className="flex min-w-[160px] flex-1 flex-col gap-1"><span className="text-[9px] tracking-[0.07em] text-muted">{t('boards:shared.releaseOwner.model.heading')}</span><span className="relative"><select className="w-full appearance-none rounded-[6px] border border-strong bg-surface-2 px-2 py-1 pr-7 text-[10.5px] text-primary" aria-label={t('boards:shared.releaseOwner.model.label')} value={model} onChange={event => setModel(event.target.value)}>{!model && <option value="">{t('boards:shared.releaseOwner.model.choose')}</option>}{model && !options?.models.some(item => `${item.provider}/${item.id}` === model) && <option value={model}>{model}</option>}{options?.models.map(item => <option key={`${item.provider}/${item.id}`} value={`${item.provider}/${item.id}`}>{item.label}</option>)}</select><Caret className="pointer-events-none absolute right-2 top-2 text-muted" direction="down" size={8} /></span></label>
    <div className="flex items-center gap-2"><PanelButton variant="secondary" accent={surface === 'map' ? 'var(--panel-map)' : 'var(--panel-kanban)'} onClick={onCancel}>{t('boards:shared.releaseOwner.cancel')}</PanelButton><PanelButton type="submit" accent={surface === 'map' ? 'var(--panel-map)' : 'var(--panel-kanban)'} disabled={!role || !model}>{t('boards:shared.releaseOwner.send')}</PanelButton></div>
    {error && <span role="alert">{error}</span>}
  </form>
}
