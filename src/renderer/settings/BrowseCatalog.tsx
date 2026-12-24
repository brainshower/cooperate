import { useT } from '../i18n'
import { skillsError } from './skillsError'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CatalogRecord, SkillEntry } from '../../shared/skills'
import { SecondaryButton } from './SettingsComponents'
import { Tooltip } from '../ui/Tooltip'
import { SkillNote } from './SkillRow'
import { skillsKey, skillsWord, type SkillsScreen } from './skillsText'
export function BrowseCatalog({
  screen,
  title,
  added,
  onAdd,
  onClose,
}: {
  /** The screen the catalog was opened from, which decides where its text comes from. */
  screen: SkillsScreen
  title: string
  added: CatalogRecord[]
  onAdd: (entry: SkillEntry) => Promise<void>
  onClose: () => void
}) {
  const t = useT()
  const [frame, setFrame] = useState({top:72,left:window.innerWidth / 2,maxHeight:window.innerHeight - 144})
  useLayoutEffect(() => {
    const modal = document.querySelector('.skills-settings')?.closest('[role="dialog"]')
    const position = () => {
      const rect = modal?.getBoundingClientRect()
      if (rect) setFrame({top:rect.top + 72,left:rect.left + rect.width / 2,maxHeight:Math.max(0,rect.height - 144)})
    }
    position()
    const observer = new ResizeObserver(position)
    if (modal) observer.observe(modal)
    window.addEventListener('resize', position)
    return () => {observer.disconnect();window.removeEventListener('resize',position)}
  }, [])
  const [loadError, setLoadError] = useState('')
  const [entries, setEntries] = useState<SkillEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState('')
  const [preview, setPreview] = useState<Record<string, string>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string[]>([])
  const version = useRef(0)
  const refresh = useCallback(async (force = false) => {
    const current = ++version.current
    setLoading(true)
    setLoadError('')
    try {
      const list = await (force
        ? window.electronAPI.skillsRefresh()
        : window.electronAPI.skillsGetIndex())
      if (current === version.current) setEntries(list)
    } catch {
      if (current === version.current)
        setLoadError(t(skillsKey(screen, 'catalog.loadFailed')))
    } finally {
      if (current === version.current) setLoading(false)
    }
  }, [t, screen])
  useEffect(() => {
    const counter = version
    void refresh()
    return () => {
      counter.current++
    }
  }, [refresh])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector('.skill-menu')) return
        e.preventDefault()
        e.stopImmediatePropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [onClose])
  const add = async (entry: SkillEntry) => {
    setBusy((b) => [...b, entry.id])
    try {
      await onAdd(entry)
      setErrors((e) => ({ ...e, [entry.id]: '' }))
    } catch (e) {
      setErrors((old) => ({ ...old, [entry.id]: skillsError(e) }))
    } finally {
      setBusy((b) => b.filter((id) => id !== entry.id))
    }
  }
  const rows = entries
    .filter((e) =>
      `${e.name} ${e.description}`.toLowerCase().includes(query.toLowerCase()),
    )
    .sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
    )
  return createPortal(
    <div
      className="skills-catalog-backdrop"
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="skills-catalog"
        style={{position:"absolute",top:frame.top,left:frame.left,transform:"translateX(-50%)",maxHeight:frame.maxHeight}}
        role="dialog"
        aria-label={title}
        aria-modal="true"
      >
        <div className="skills-header skills-catalog-header">
          <h4>{title}</h4>
          <input
            autoFocus
            aria-label={t(skillsKey(screen, 'catalog.searchLabel'))}
            placeholder={t(skillsKey(screen, 'catalog.searchPlaceholder'))}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-xs text-primary placeholder:text-muted outline-none"
          />
          <SecondaryButton onClick={() => void refresh(true)}>
            {t(skillsKey(screen, 'catalog.refresh'))}
          </SecondaryButton>
          <SecondaryButton onClick={onClose}>{t(skillsKey(screen, 'catalog.done'))}</SecondaryButton>
        </div>
        <div className="skills-catalog-rows">
        {loadError && (
          <SkillNote
            text={loadError}
            action={t(skillsWord(screen, 'retry'))}
            onAction={() => void refresh(true)}
          />
        )}
        {loading ? (
          <div className="skills-empty">{t(skillsKey(screen, 'catalog.loading'))}</div>
        ) : loadError ? null : !rows.length ? (
          <div className="skills-empty">
            {query
              ? t(skillsKey(screen, 'catalog.noMatch'), { query })
              : t(skillsKey(screen, 'catalog.empty'))}
          </div>
        ) : (
          rows.map((entry) => (
            <div
              className="skill-row"
              key={entry.id}
              onClick={() => {
                setExpanded(expanded === entry.id ? '' : entry.id)
                if (!preview[entry.id])
                  void window.electronAPI
                    .skillsGetPreview(entry)
                    .then((text) =>
                      setPreview((p) => ({ ...p, [entry.id]: text })),
                    )
                    .catch((e) =>
                      setPreview((p) => ({ ...p, [entry.id]: skillsError(e) })),
                    )
              }}
            >
              <div className="skill-left">
                <Tooltip label={entry.source.repo}>
                  <button className="skill-name">{entry.name}</button>
                </Tooltip>
                <div className="skill-description">{entry.description}</div>
              </div>
              <div onClick={(e) => e.stopPropagation()}>
                {added.some((r) => r.skillId === entry.id) ? (
                  <span
                    className="text-[11px] px-2 py-1"
                    style={{ color: 'var(--activity-green)' }}
                  >
                    {t(skillsKey(screen, 'catalog.added'))}
                  </span>
                ) : (
                  <SecondaryButton
                    className="skills-emphasis"
                    disabled={busy.includes(entry.id)}
                    onClick={() => void add(entry)}
                  >
                    {t(skillsWord(screen, 'add'))}
                  </SecondaryButton>
                )}
              </div>
              {errors[entry.id] && (
                <SkillNote
                  text={errors[entry.id]}
                  action={t(skillsWord(screen, 'retry'))}
                  onAction={() => void add(entry)}
                />
              )}{' '}
              {expanded === entry.id && (
                <pre
                  className="skill-preview"
                  onClick={(e) => e.stopPropagation()}
                >
                  {preview[entry.id] ?? t(skillsWord(screen, 'loading'))}
                </pre>
              )}
            </div>
          ))
        )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
