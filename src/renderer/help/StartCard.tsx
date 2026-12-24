import { ChatCircle, FileText, Globe, MagnifyingGlass, Question } from '@phosphor-icons/react'
import { shortcutKeysLabel } from '../../shared/i18n/labels'
import { useT } from '../i18n'
import { runAction } from '../lib/runAction'
import { useAppStore } from '../stores/appStore'
import { useResolvedShortcuts } from '../stores/shortcutStore'
import { Keycap } from './Keycap'

const actions = [
  ['newAgent', ChatCircle],
  ['newBrowser', Globe],
  ['newEditor', FileText],
  ['commandPalette', MagnifyingGlass],
] as const

export function StartCard({ workspaceId }: { workspaceId?: string }) {
  const t = useT()
  const shortcuts = useResolvedShortcuts()
  const empty = useAppStore(state => {
    const workspace = state.workspaces.find(ws => ws.id === (workspaceId ?? state.selectedWorkspaceId))
    return workspace && Object.values(workspace.panels).every(panel => panel.type === 'canvas')
  })
  if (!empty) return null

  // Let runAction apply watching permissions per command, as in the palette.
  return (
    <section
      data-testid="start-card"
      data-window-chrome
      aria-label={t('common:startCard.title')}
      className="pointer-events-auto flex w-[400px] max-w-[95%] shrink-0 flex-col gap-1 overflow-hidden rounded-xl border border-[var(--help-fill)] bg-surface-1 pb-5 text-[14px] text-primary"
      style={{ boxShadow: '0 24px 60px var(--shadow-node)' }}
    >
      <header className="mb-2.5 flex items-center gap-2.5 bg-[var(--help-fill)] px-4 py-3 text-[var(--help-on-fill)]">
        <Question size={18} role="img" aria-label={t('common:startCard.help')} />
        <h2 className="font-semibold">{t('common:startCard.title')}</h2>
      </header>
      {actions.map(([action, Icon]) => (
        <button
          key={action}
          type="button"
          data-testid="start-card-action"
          data-action={action}
          className="mx-3 flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-hover focus-visible:bg-[var(--surface-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--border-focus)]"
          onClick={() => void runAction(action)}
        >
          <Icon size={18} color="var(--help-accent)" />
          <span className="flex-1">{t(`common:startCard.${action}`)}</span>
          {shortcuts[action].key && <Keycap>{shortcutKeysLabel(shortcuts[action])}</Keycap>}
        </button>
      ))}
      <footer className="mx-3 mt-2 flex items-center justify-between border-t border-subtle px-2 pt-3 text-[13px]">
        <button
          type="button"
          className="cursor-pointer text-[var(--help-accent)] hover:text-[var(--help-accent-hover)] focus-visible:text-[var(--help-accent-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]"
          onClick={() => void runAction('shortcutHelp')}
        >
          {t('common:startCard.all')}
        </button>
        {shortcuts.shortcutHelp.key && <Keycap>{shortcutKeysLabel(shortcuts.shortcutHelp)}</Keycap>}
      </footer>
    </section>
  )
}
