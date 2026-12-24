import { useT } from '../i18n'
import { skillsKey } from './skillsText'
import { useState } from 'react'
import { Trash } from '@phosphor-icons/react'
import { SecondaryButton, TextInput } from './SettingsComponents'
import { SkillNote } from './SkillRow'
import { Tooltip } from '../ui/Tooltip'
import { skillPath } from '../../shared/skillsResolve'
import { PROJECT_AGENT_DIR } from '../../shared/brandFolders'
export function SkillFolders({
  global,
  remote,
  machine,
  root,
  home,
  folders,
  missing,
  onChange,
  error,
  onRetry,
}: {
  error?: string
  onRetry?: () => void
  global: boolean
  remote: boolean
  machine: string
  root: string
  home: string
  folders: string[]
  missing: string[]
  onChange: (type: 'add-folder' | 'remove-folder', folder: string) => void
}) {
  const t = useT()
  const screen = global ? 'global' : 'workspace'
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')
  const [duplicate, setDuplicate] = useState(false)
  const choose = (folder: string) => {
    const resolved = skillPath(folder, global ? home : root, home).replace(/\/+$/, '')
    if ([...builtins, ...folders].some(existing => skillPath(existing, global ? home : root, home).replace(/\/+$/, '') === resolved)) { setDuplicate(true); return false }
    setDuplicate(false); onChange('add-folder', folder); return true
  }
  const add = () => {
    if (!draft.startsWith('/')) return
    if (!choose(draft)) return
    setAdding(false)
    setDraft('')
  }
  const hintText = ` · ${t(skillsKey(screen, 'folders.hint'))}`
  const builtins = global
    ? ['~/.agents/skills/']
    : ['.agents/skills/', `${PROJECT_AGENT_DIR}/skills/`]
  return (
    <section className="skills-block">
      <div className="skills-header">
        <h4>
          {t(skillsKey(screen, 'folders.title'))}
          {!global && <span className="skills-hint">{hintText}</span>}
        </h4>
        <SecondaryButton
          onClick={() => {
            if (remote) setAdding(true)
            else
              void window.electronAPI.openFolderDialog(global ? home : root).then((folder) => {
                if (folder) choose(folder)
              })
          }}
        >
          {t(skillsKey(screen, 'folders.add'))}
        </SecondaryButton>
      </div>
      <p className="skills-intro">{t(skillsKey(screen, 'folders.intro'))}</p>
      {duplicate && <p role="alert" className="text-[13px] text-status-failed py-2">{t(skillsKey(screen, 'folders.duplicate'))}</p>}
      {error && <SkillNote text={error} action={t('common:actions.retry')} onAction={onRetry} block />}
      {adding && (
        <div className="skills-header skills-folder-add">
          <TextInput
            layoutClassName="flex-1 px-[11px]"
            value={draft}
            onChange={setDraft}
            placeholder={t(skillsKey(screen, 'folders.pathPlaceholder'), { machine })}
            className="font-mono"
            onKeyDown={(e) => {
              if (e.key === 'Enter') add()
              if (e.key === 'Escape') {
                e.stopPropagation()
                setAdding(false)
              }
            }}
          />
          <SecondaryButton className="skills-emphasis" onClick={add}>{t('common:actions.add')}</SecondaryButton>
          <SecondaryButton onClick={() => setAdding(false)}>
            {t('common:actions.cancel')}
          </SecondaryButton>
        </div>
      )}
      <div className="skills-list">
      {[...builtins, ...folders].map((folder, i) => {
        const builtin = i < builtins.length
        const absent =
          !builtin &&
          missing.includes(skillPath(folder, global ? home : root, home))
        const display =
          home && folder.startsWith(home + '/')
            ? '~' + folder.slice(home.length)
            : folder
        return (
          <div key={folder} className="skills-folder">
            <code
              className={absent ? 'skills-missing' : undefined}
            >
              {display}
            </code>
            {builtin ? (
              <span className="skill-pill">{t(skillsKey(screen, 'folders.builtIn'))}</span>
            ) : absent ? (
              <span
                className="skill-pill skills-missing"
                style={{
                  borderColor:
                    'color-mix(in srgb,var(--status-failed) 30%,transparent)',
                }}
              >
                {t(skillsKey(screen, 'folders.notFound'))}
              </span>
            ) : null}
            <span className="flex-1" />
            {!builtin && (
              <Tooltip label={t(skillsKey(screen, 'folders.remove'))}>
                <button
                  className="skill-hover-button"
                  aria-label={t(skillsKey(screen, 'folders.removeFolder'), { folder })}
                  onClick={() => onChange('remove-folder', folder)}
                >
                  <Trash size={12} />
                </button>
              </Tooltip>
            )}
          </div>
        )
      })}
      </div>
    </section>
  )
}
