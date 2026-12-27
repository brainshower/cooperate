import { flagBoxOwnsEscape } from '../context/flag/flagStore'
import { useExternalTools } from './useExternalTools'
import { SettingsAttentionDot, useSettingsAttention } from './SettingsAttention'
import { ExternalToolsSettings } from './ExternalToolsSettings'
import { settingsDialogSize } from './settingsDialogSize'
import { SettingsLink } from './SettingsLink'
import { SettingsWorkspaceContext } from './SettingsWorkspaceContext'
import { SECTION_SIDES, SideMark } from './SideMark'
import { ServedListsMark } from './ServedLists'
import { SettingsFeedbackContext, SecondaryButton } from './SettingsComponents'
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Trans } from 'react-i18next'
import { MagnifyingGlass, Folder } from '@phosphor-icons/react'
import { globalKeys, sectionKey } from './settingsSections'
import type { NsKey } from '../../shared/i18n'
import { useT } from '../i18n'
import { useHostWindow } from '../lib/hostWindow'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { useWorkspaceConfigStore } from '../stores/workspaceConfigStore'
import { useHasRepo } from '../nav/useHasRepo'
import { Modal } from '../ui/Modal'
import {
  GLOBAL_SECTION_IDS,
  WORKSPACE_SECTION_IDS,
  resolveSectionForScreen,
  type SettingsTarget,
  type GlobalSectionId,
  type WorkspaceSectionId,
} from './settingsSections'
import { SETTINGS_REGISTRY, searchSettings } from './registry'
import { SettingsSearchContext } from './SettingsSearchContext'
import { SettingsNotice } from './SettingsNotice'
import { GeneralSettings } from './GeneralSettings'
import { AppearanceSettings } from './AppearanceSettings'
import { ConnectionsSettings } from './ConnectionsSettings'
import { AiSettings } from './AiSettings'
import { VoiceSettings } from './VoiceSettings'
import { CanvasSettings } from './CanvasSettings'
import { BrowserSettings } from './BrowserSettings'
import { ExtensionsSettings } from './ExtensionsSettings'
import { ExtensionsIntroMore } from './ExtensionsIntroMore'
import { ShortcutSettings, ShortcutResetButton } from './ShortcutSettings'
import { TerminalSettings } from './TerminalSettings'
import { TerminalAgentsSettings } from './TerminalAgentsSettings'
import { AdvancedSettings } from './AdvancedSettings'
import { WorkspaceSettings } from './WorkspaceSettings'
import type { SettingEntry } from './registry/types'
import './settingsDialog.css'

const components = {
  general: GeneralSettings,
  connections: ConnectionsSettings,
  appearance: AppearanceSettings,
  ai: AiSettings,
  voice: VoiceSettings,
  canvas: CanvasSettings,
  browser: BrowserSettings,
  extensions: ExtensionsSettings,
  'external-tools': ExternalToolsSettings,
  'keyboard-shortcuts': ShortcutSettings,
  terminal: TerminalSettings,
  'terminal-agents': TerminalAgentsSettings,
  advanced: AdvancedSettings,
}
export interface SettingsDialogProps {
  isOpen: boolean
  onClose: () => void
  target?: SettingsTarget
}
export function SettingsDialog({ isOpen, onClose, target }: SettingsDialogProps) {
  const [extensionActions, setExtensionActions] = useState<HTMLDivElement | null>(null)
  const attention = useSettingsAttention()
  const t = useT()
  const { doc, win } = useHostWindow()
  const [size, setSize] = useState(() => settingsDialogSize(win.innerWidth, win.innerHeight))
  useLayoutEffect(() => {
    if (!isOpen) return
    const resize = () => setSize(settingsDialogSize(win.innerWidth, win.innerHeight))
    resize()
    win.addEventListener('resize', resize)
    return () => win.removeEventListener('resize', resize)
  }, [win, isOpen])
  const screen = target?.screen ?? 'global'
  const workspaces = useAppStore((s) => s.workspaces)
  const selectedId = useAppStore((s) => s.selectedWorkspaceId)
  const lastWorkspace = useRef<string>()
  if (target?.screen === 'workspace') lastWorkspace.current = target.workspaceId
  const workspaceId =
    target?.screen === 'workspace' ? target.workspaceId : (lastWorkspace.current ?? selectedId)
  const workspace = workspaces.find((w) => w.id === workspaceId)
  const snapshot = useWorkspaceConfigStore((s) =>
    workspaceId ? s.workspaces[workspaceId] : undefined
  )
  const failure = useWorkspaceConfigStore((s) =>
    workspaceId ? s.failures[workspaceId] : undefined
  )
  const saveError = useWorkspaceConfigStore((s) =>
    workspaceId ? s.errors[workspaceId] : undefined
  )
  const hasRepo = useHasRepo(workspaceId ?? '', workspace?.rootPath ?? '')
  const workspaceRoot = useRef(workspace?.rootPath)
  workspaceRoot.current = workspace?.rootPath
  const [query, setQuery] = useState('')
  const [active, setActive] = useState<string>(() =>
    resolveSectionForScreen(screen, target?.section)
  )
  const [navFocus, setNavFocus] = useState(active)
  const [expanded, setExpanded] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const nav = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const node = nav.current
    if (!isOpen || !node || typeof ResizeObserver === 'undefined') return
    const measure = () =>
      node.parentElement?.toggleAttribute('data-overflowing', node.scrollHeight > node.clientHeight)
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    measure()
    return () => observer.disconnect()
  }, [isOpen, screen, query])
  const globalLastSection = useRef<GlobalSectionId>('general')
  const { tools: externalTools } = useExternalTools(false)
  const matches = useMemo(() => searchSettings(query, t, undefined, externalTools.map(tool => tool.name)), [query, t, externalTools])
  const available = (entry: SettingEntry) =>
    entry.screen === 'global' ||
    ((!entry.needsFolder || !!workspace?.rootPath) &&
      (!entry.gitOnly || hasRepo) &&
      (!entry.localOnly || !workspace?.connection))
  const own = matches.filter((entry) => entry.screen === screen && available(entry))
  const other = matches.filter(
    (entry) => entry.screen !== screen && (workspace ? available(entry) : true)
  )
  const ids =
    screen === 'global'
      ? [...GLOBAL_SECTION_IDS]
      : workspace?.rootPath
        ? WORKSPACE_SECTION_IDS.filter((id) => id !== 'worktrees' || hasRepo)
        : ['appearance']
  const shownSection = ids.includes(active) ? active : ids[0]
  const navIds = query.trim() ? ids.filter((id) => own.some((entry) => entry.section === id)) : ids
  useEffect(
    () => () => {
      if (screen === 'workspace' && workspaceId)
        void window.electronAPI.workspaceConfigDismissCorrupt?.(workspaceId)
    },
    [isOpen, screen, workspaceId]
  )
  useEffect(() => {
    if (!workspaceId || !isOpen || screen !== 'workspace') return
    void useWorkspaceConfigStore.getState().load(workspaceId)
  }, [
    workspaceId,
    workspace?.rootPath,
    workspace?.runtime?.phase,
    workspace?.rootPathError,
    isOpen,
    screen,
    target,
  ])
  useEffect(() => {
    if (screen === 'workspace' && !workspace) onClose()
  }, [workspace, screen, onClose])
  useLayoutEffect(() => {
    if (!isOpen) return
    const next = target?.section
      ? resolveSectionForScreen(screen, target.section)
      : screen === 'global'
        ? globalLastSection.current
        : workspaceRoot.current
          ? 'about'
          : 'appearance'
    setActive(next)
    setNavFocus(next)
    setQuery('')
    setExpanded(false)
    search.current?.focus()
  }, [isOpen, target, screen])
  useEffect(() => {
    if (screen === 'global') globalLastSection.current = active as GlobalSectionId
  }, [screen, active])
  useLayoutEffect(() => {
    if (content.current) content.current.scrollTop = 0
  }, [active, screen])
  useEffect(() => {
    if (!isOpen || !target || query) return
    if (!target.anchor) {
      if (!target.section || target.section !== active) return
      const node = content.current?.querySelector<HTMLElement>('[data-settings-section-arrival]')
      if (!node) return
      node.setAttribute('data-settings-highlight', '')
      node.querySelector<HTMLElement>('h2')?.focus()
      const timer = win.setTimeout(() => node.removeAttribute('data-settings-highlight'), 2300)
      return () => {
        win.clearTimeout(timer)
        node.removeAttribute('data-settings-highlight')
      }
    }
    const entry = SETTINGS_REGISTRY.find(
      (entry) =>
        entry.screen === screen && entry.section === active && entry.anchor === target.anchor
    )
    if (!entry) return
    let highlighted: HTMLElement | undefined
    let timer: number | undefined
    let fallback: number | undefined
    let observer: MutationObserver | undefined
    const arrive = (force = false) => {
      if (highlighted) return true
      const exact = content.current?.querySelector<HTMLElement>(`[data-anchor="${entry.anchor}"]`)
      // Content still loading above the target would push it out of view after the scroll.
      if (!force && content.current?.querySelector('[data-settings-loading]')) return false
      const node =
        exact ??
        (entry.group
          ? content.current?.querySelector<HTMLElement>(`[data-anchor="${entry.group}"]`)
          : undefined)
      if (!node) return false
      observer?.disconnect()
      if (fallback !== undefined) win.clearTimeout(fallback)
      highlighted = node
      node.setAttribute('data-settings-highlight', '')
      node.scrollIntoView({ block: 'nearest' })
      node.querySelector<HTMLElement>('button, input, select, textarea, [tabindex="0"]')?.focus()
      timer = win.setTimeout(() => node.removeAttribute('data-settings-highlight'), 2300)
      return true
    }
    if (!arrive() && content.current) {
      observer = new MutationObserver(() => arrive())
      observer.observe(content.current, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-settings-loading'],
      })
      // A load that never finishes still lands on the target.
      fallback = win.setTimeout(() => arrive(true), 3000)
    }
    return () => {
      observer?.disconnect()
      if (fallback !== undefined) win.clearTimeout(fallback)
      if (timer !== undefined) win.clearTimeout(timer)
      highlighted?.removeAttribute('data-settings-highlight')
    }
  }, [isOpen, target, active, screen, query, win, hasRepo])
  useEffect(() => {
    if (!isOpen) return
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !flagBoxOwnsEscape(event.target)) {
        if (
          useUIStore.getState().shortcutRecording ||
          doc.querySelector('[role="menu"], [data-model-picker], [data-settings-confirm]')
        )
          return
        event.preventDefault()
        if (query) {
          setQuery('')
          search.current?.focus()
        } else onClose()
      }
      if (event.key === 'Tab' && root.current) {
        const dialog = root.current.closest('[role="dialog"]')
        const controls = Array.from(
          dialog?.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]'
          ) ?? []
        ).filter((el) => el.tabIndex >= 0 && el.getClientRects().length)
        const first = controls[0],
          last = controls.at(-1)
        if (event.shiftKey && doc.activeElement === first) {
          event.preventDefault()
          last?.focus()
        } else if (!event.shiftKey && doc.activeElement === last) {
          event.preventDefault()
          first?.focus()
        }
      }
    }
    doc.addEventListener('keydown', keydown)
    return () => doc.removeEventListener('keydown', keydown)
  }, [isOpen, doc, query, onClose])
  if (!isOpen) return null
  const navigate = (id: string) => {
    setActive(id)
    setNavFocus(id)
    if (query.trim())
      content.current
        ?.querySelector(`[data-section-id="${id}"]`)
        ?.scrollIntoView({ block: 'start' })
  }
  const renderSection = (id: string, results?: SettingEntry[]) => {
    const entries = SETTINGS_REGISTRY.filter(
      (entry) => entry.screen === screen && entry.section === id
    )
    const Component = components[id as GlobalSectionId]
    return (
      <section
        key={id}
        data-section-id={id}
        id={`settings-section-${id}`}
        data-settings-results={results ? '' : undefined}
      >
        {results ? (
          <h3 className="settings-result-heading">
            {t(sectionKey(screen, id))}
            {(screen === 'global'
              ? ['terminal', 'terminal-agents', 'advanced'].includes(id)
              : ['terminal-agents', 'worktrees'].includes(id)) && (
              <span className="font-medium text-muted">
                {' '}
                ·{' '}
                {t(
                  screen === 'global'
                    ? 'settings:navigation.developer'
                    : 'workspaceConfig:navigation.developer'
                )}
              </span>
            )}
            {[...new Set(results.map((result) => result.group).filter(Boolean))].map((group) => (
              <span key={group} className="font-medium text-muted">
                {' '}
                › {t(entries.find((entry) => entry.anchor === group)!.labelKey)}
              </span>
            ))}
          </h3>
        ) : (
          <div data-settings-section-arrival>
            <div className="flex items-start justify-between gap-4">
              <h2 tabIndex={-1} className={id === 'external-tools' ? 'settings-section-title settings-external-tools-title' : 'settings-section-title'}>
                {t(sectionKey(screen, id))}
                {screen === 'global' && <SideMark keys={SECTION_SIDES[id]} />}
                {screen === 'global' && (id === 'extensions' || id === 'external-tools') && <ServedListsMark />}
              </h2>
              {screen === 'global' && id === 'extensions' && <div ref={setExtensionActions} />}
              {screen === 'global' && id === 'keyboard-shortcuts' && <ShortcutResetButton />}
            </div>
            <p className="settings-section-intro">
              {id === 'external-tools' ? t(sectionKey(screen, id, true)) : screen === 'global' ? (
                <Trans
                  ns="settings"
                  i18nKey={
                    `intros.${id in globalKeys ? globalKeys[id as keyof typeof globalKeys] : id}` as Extract<
                      NsKey<'settings'>,
                      `intros.${string}`
                    >
                  }
                  components={{ code: <code /> }}
                />
              ) : (
                <Trans
                  ns="workspaceConfig"
                  i18nKey={`intros.${id}` as Extract<NsKey<'workspaceConfig'>, `intros.${string}`>}
                  components={{ code: <code /> }}
                />
              )}
              {screen === 'global' && id === 'extensions' && <ExtensionsIntroMore />}
              {screen === 'global' && id === 'canvas' && workspace && (
                <>
                  {' '}
                  <Trans
                    ns="settings"
                    i18nKey="canvas.workspaceAppearance"
                    values={{ name: workspace.name }}
                    components={{
                      target: <SettingsLink workspaceId={workspace.id} section="appearance" />,
                    }}
                  />
                </>
              )}
              {screen === 'workspace' && id === 'voice' && (
                <>
                  {' '}
                  <SettingsLink section="voice">{t('workspaceConfig:voice.global')}</SettingsLink>
                </>
              )}
              {screen === 'global' && id === 'ai' && (
                <>
                  {' '}
                  <SettingsLink section="connections">
                    {t('settings:sections.connections')}
                  </SettingsLink>
                </>
              )}
            </p>
          </div>
        )}
        <SettingsSearchContext.Provider
          value={{
            query: results ? query.toLocaleLowerCase().trim() : '',
            entries,
            matches: new Set(results?.map((e) => e.anchor)),
          }}
        >
          {screen === 'global' ? (
            <SettingsWorkspaceContext.Provider
              value={workspace ? { id: workspace.id, name: workspace.name } : undefined}
            >
              {id === 'extensions' ? <ExtensionsSettings actions={extensionActions} /> :
                id === 'keyboard-shortcuts' ? <ShortcutSettings /> : <Component />}
            </SettingsWorkspaceContext.Provider>
          ) : (
            <SettingsFeedbackContext.Provider value={failure}>
              <fieldset
                disabled={snapshot?.editable === false && snapshot.reason !== 'no-folder'}
                className="min-w-0"
              >
                <WorkspaceSettings
                  hasRepo={hasRepo}
                  workspaceId={workspaceId!}
                  section={id as WorkspaceSectionId}
                />
              </fieldset>
            </SettingsFeedbackContext.Provider>
          )}
        </SettingsSearchContext.Provider>
      </section>
    )
  }
  return (
    <Modal
      onClose={onClose}
      width={size.width}
      height={size.height}
      fitWindow
      closeLast
      closeOnEscape={false}
      zClassName="z-[100001]"
      bodyClassName="contents"
      title={
        screen === 'global' ? (
          t('settings:window.title')
        ) : (
          <span data-testid="workspace-configuration-title" className="inline-flex items-center gap-[9px] max-w-full">
            <Trans
              ns="workspaceConfig"
              i18nKey="title"
              values={{ name: workspace?.name ?? '' }}
              components={{
                label: <span className="shrink-0" />,
                marker: (
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ background: workspace?.color || 'var(--surface-5)' }}
                  />
                ),
                name: <span className="truncate" />,
              }}
            />
          </span>
        )
      }
    >
      {screen === 'workspace' && snapshot?.reason && snapshot.reason !== 'no-folder' && (
        <SettingsNotice
          tone="warning"
          banner
          action={
            <>
              {snapshot.reason === 'disconnected' && (
                <button
                  className="inline-flex h-7 items-center px-2.5 rounded-[7px] border border-subtle bg-surface-3 text-[12.5px] font-medium"
                  onClick={() => void useAppStore.getState().retryRuntime(workspaceId!)}
                >
                  {t('workspaceConfig:reconnect')}
                </button>
              )}
              {snapshot.reason === 'missing-folder' && (
                <button
                  className="inline-flex h-7 items-center px-2.5 rounded-[7px] border border-subtle bg-surface-3 text-[12.5px] font-medium"
                  onClick={() => {
                    void window.electronAPI.openFolderDialog().then((folder) => {
                      if (folder) void useAppStore.getState().setWorkspaceRootPath(workspaceId!, folder)
                    })
                  }}
                >
                  {t('workspaceConfig:chooseFolder')}
                </button>
              )}
            </>
          }
        >
          <Trans
            ns="workspaceConfig"
            i18nKey={snapshot.reason === 'missing-folder' ? 'missingFolder' : 'disconnected'}
            components={{ strong: <strong className="font-semibold text-primary" /> }}
            values={{
              path: workspace?.rootPath ?? '',
              machine:
                workspace?.connection?.kind === 'server'
                  ? workspace.connection.host
                  : workspace?.connection?.kind === 'wsl'
                    ? workspace.connection.distro
                    : '',
            }}
          />
        </SettingsNotice>
      )}
      <div
        ref={root}
        className="settings-dialog-body"
        data-settings-dialog
        data-testid="settings-dialog"
        data-settings-screen={screen}
      >
        <aside className="settings-sidebar">
          <div className="settings-search">
            <MagnifyingGlass size={13} />
            <input
              ref={search}
              value={query}
              placeholder={t(
                screen === 'global'
                  ? 'settings:window.search.placeholder'
                  : 'workspaceConfig:search'
              )}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  content.current
                    ?.querySelector<HTMLElement>('button, input, select, textarea, [tabindex="0"]')
                    ?.focus()
                }
              }}
            />
          </div>
          <nav
            ref={nav}
            className="settings-nav"
            aria-label={t(
              screen === 'global' ? 'settings:window.title' : 'workspaceConfig:navigation.label'
            )}
          >
            {query.trim() && !navIds.length && (
              <p className="text-[13px] text-muted px-3 py-2">
                {t(
                  screen === 'global'
                    ? 'settings:navigation.noMatches'
                    : 'workspaceConfig:navigation.noMatches'
                )}
              </p>
            )}
            {navIds.map((id) => (
              <Fragment key={id}>
                {id ===
                  navIds.find((item) =>
                    screen === 'global'
                      ? ['terminal', 'terminal-agents', 'advanced'].includes(item)
                      : ['terminal-agents', 'worktrees'].includes(item)
                  ) && (
                  <div className="settings-developer">
                    {t(
                      screen === 'global'
                        ? 'settings:navigation.developer'
                        : 'workspaceConfig:navigation.developer'
                    )}
                  </div>
                )}
                <button
                  tabIndex={id === (navIds.includes(navFocus) ? navFocus : navIds[0]) ? 0 : -1}
                  aria-current={!query.trim() && shownSection === id ? 'page' : undefined}
                  onClick={() => navigate(id)}
                  onFocus={() => setNavFocus(id)}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                      event.preventDefault()
                      const index = Math.max(
                        0,
                        Math.min(
                          navIds.length - 1,
                          navIds.indexOf(id) + (event.key === 'ArrowDown' ? 1 : -1)
                        )
                      )
                      const next = navIds[index]
                      setNavFocus(next)
                      ;(
                        event.currentTarget.parentElement?.querySelectorAll('button')[
                          index
                        ] as HTMLButtonElement
                      )?.focus()
                    }
                  }}
                >
                  {t(sectionKey(screen, id))}
                  {screen === 'global' && attention.some(item => item.section === id) && <SettingsAttentionDot spot="nav" />}
                </button>
              </Fragment>
            ))}
          </nav>
        </aside>
        <main ref={content} className="settings-content" data-sidebar-scrollarea>
          {screen === 'workspace' && snapshot?.reason === 'no-folder' && (
            <SettingsNotice
              tone="info"
              className="settings-notice-screen"
              icon={<Folder size={16} aria-hidden />}
              action={
                <button
                  className="inline-flex shrink-0 h-7 items-center px-2.5 rounded-[7px] bg-primary-fill text-inverse text-[12.5px] font-semibold"
                  onClick={() => {
                    void window.electronAPI.openFolderDialog().then((folder) => {
                      if (folder)
                        void useAppStore.getState().setWorkspaceRootPath(workspaceId!, folder)
                    })
                  }}
                >
                  {t('workspaceConfig:chooseFolder')}
                </button>
              }
            >
              <Trans
                ns="workspaceConfig"
                i18nKey="noFolder"
                components={{ strong: <strong className="font-semibold text-primary" /> }}
              />
            </SettingsNotice>
          )}
          {screen === 'workspace' &&
            (snapshot?.corruptBackup || snapshot?.corruptKeepingValues) && (
              <SettingsNotice className="settings-notice-screen" tone="warning">
                {snapshot.corruptKeepingValues ? (
                  <>
                    {t('workspaceConfig:corruptKeepingValues')}
                    {snapshot.corruptBackup && (
                      <> {t('workspaceConfig:corruptBackup', { name: snapshot.corruptBackup })}</>
                    )}
                  </>
                ) : (
                  t('workspaceConfig:corrupt', { name: snapshot.corruptBackup })
                )}
              </SettingsNotice>
            )}
          {query.trim() ? (
            <>
              {navIds.map((id) =>
                renderSection(
                  id,
                  own.filter((entry) => entry.section === id)
                )
              )}
              {!!other.length && (
                <section className="settings-other-screen" data-other-screen>
                  <h3 className="settings-subheading flex items-center gap-2">
                    {screen === 'global' && workspace && (
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ background: workspace.color || 'var(--surface-5)' }}
                      />
                    )}
                    {t(
                      screen === 'global'
                        ? workspace
                          ? 'settings:navigation.otherWorkspace'
                          : 'settings:navigation.otherWorkspaceNoName'
                        : 'workspaceConfig:navigation.otherGlobal',
                      { name: workspace?.name ?? '' }
                    )}
                  </h3>
                  {screen === 'global' && !workspace && (
                    <p className="text-[13px] text-muted">
                      {t('settings:navigation.openWorkspace')}
                    </p>
                  )}
                  {(expanded ? other : other.slice(0, 4)).map((entry) => (
                    <div key={`${entry.section}:${entry.anchor}`} className="settings-other-item">
                      <span>
                        <span className="text-muted">
                          {t(sectionKey(entry.screen, entry.section))} ›{' '}
                        </span>
                        {t(entry.labelKey)}
                      </span>
                      {(entry.screen !== 'workspace' || workspace) && (
                        <button
                          className="text-link hover:underline"
                          onClick={() =>
                            useUIStore.getState().openSettings(
                              entry.screen === 'workspace'
                                ? {
                                    screen: 'workspace',
                                    workspaceId: workspaceId!,
                                    section: entry.section as WorkspaceSectionId,
                                    anchor: entry.anchor,
                                  }
                                : {
                                    screen: 'global',
                                    section: entry.section as GlobalSectionId,
                                    anchor: entry.anchor,
                                  }
                            )
                          }
                        >
                          {t(
                            screen === 'global'
                              ? 'settings:navigation.open'
                              : 'workspaceConfig:navigation.open'
                          )}
                        </button>
                      )}
                    </div>
                  ))}
                  {!expanded && other.length > 4 && (
                    <div className="settings-other-more">
                      <SecondaryButton onClick={() => setExpanded(true)}>
                        {t(
                          screen === 'global'
                            ? 'settings:navigation.showAll'
                            : 'workspaceConfig:navigation.showAll'
                        )}
                      </SecondaryButton>
                    </div>
                  )}
                </section>
              )}
              {!own.length && !other.length && (
                <p className="settings-empty">
                  {t(
                    screen === 'global'
                      ? 'settings:navigation.noGlobal'
                      : 'workspaceConfig:navigation.noWorkspace',
                    { query }
                  )}
                </p>
              )}
            </>
          ) : (
            renderSection(shownSection)
          )}
          {screen === 'workspace' && saveError && (
            <p role="alert" className="text-[13px] text-status-failed mt-3">
              {saveError}
            </p>
          )}
        </main>
      </div>
    </Modal>
  )
}
