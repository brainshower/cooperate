import { WorkspaceDiagnostics } from './WorkspaceDiagnostics'
import { WorkspaceExternalTools } from './WorkspaceExternalTools'
import { SettingsNotice } from './SettingsNotice'
import { Trans } from 'react-i18next'
import { Warning, Plus, X, CircleNotch, Check, Info } from '@phosphor-icons/react'
import { useSettingsSearch } from './SettingsSearchContext'
import { messageText, t as translate } from '../../shared/i18n'
import { resolveAgentHookMode, type AgentHookMode } from '../../shared/agentHookModes'
import { Fragment, useCallback, useEffect, useId, useRef, useState } from 'react'
import { useT } from '../i18n'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { useWorkspaceConfig, useWorkspaceConfigStore } from '../stores/workspaceConfigStore'
import { openFileAsPanel } from '../lib/fs/fileRouting'
import { isLocalLocator, parseLocator } from '../../shared/runtimeLocator'
import {
  checkWorktreeLinkEntry,
  validExclusion,
  WORKTREE_LINK_MESSAGES,
} from '../../shared/workspaceConfig'
import { FILE_EXCLUSIONS } from '../../shared/types'
import { AGENTS } from '../../shared/agents'
import { inspectAgentCliHooks, type AgentCliHookState } from '../lib/agent/agentCliHooks'
import { BUILTIN_WALLPAPERS, builtinWallpaperPath } from '../lib/builtinWallpapers'
import { SkillsSettings } from './SkillsSettings'
import {
  SettingRow,
  Toggle,
  Segmented,
  Slider,
  TextInput,
  SecondaryButton,
} from './SettingsComponents'
import { SettingsLink } from './SettingsLink'
import { btn } from '../ui/Modal'
import type { WorkspaceSectionId } from './settingsSections'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { ServerMark, useJoinedServerName, useServedSettings } from './SideMark'
import { useControlStore } from '../lib/workspace/workspaceControl'

const HOOK_MODES: readonly AgentHookMode[] = ['auto', 'on', 'off']

async function openWorkspaceFile(
  workspaceId: string,
  file: string,
  description = false
): Promise<void> {
  await useAppStore.getState().selectWorkspace(workspaceId)
  useUIStore.getState().closeSettings()
  const panelId = openFileAsPanel(workspaceId, file)
  if (panelId && description) {
    const workspace = useAppStore.getState().workspaces.find((w) => w.id === workspaceId)
    useAppStore
      .getState()
      .renamePanelByUser(
        workspaceId,
        panelId,
        translate('workspaceConfig:about.editorTitle', { name: workspace?.name ?? '' })
      )
  }
}
function instructionPlace(
  file: string,
  root: string | undefined,
  home: string | undefined,
  t: ReturnType<typeof useT>
): string {
  const folder = file.replace(/[/\\][^/\\]*$/, '')
  if (folder === root) return t('workspaceConfig:about.projectFolder')
  if (home && folder === home) return t('workspaceConfig:about.homeFolder')
  const parsed = parseLocator(folder)
  const homePath = home && parseLocator(home)
  if (
    homePath &&
    parsed.runtimeId === homePath.runtimeId &&
    (parsed.path.startsWith(`${homePath.path}/`) || parsed.path.startsWith(`${homePath.path}\\`))
  )
    return `~${parsed.path.slice(homePath.path.length)}`
  return parsed.path
}
type WorkspaceSectionProps = { workspaceId: string; hasRepo?: boolean }

export function WorkspaceSettings({
  workspaceId,
  section,
  hasRepo = false,
}: WorkspaceSectionProps & { section: WorkspaceSectionId }) {
  const workspace = useAppStore((s) => s.workspaces.find((w) => w.id === workspaceId))
  if (!workspace) return null
  const props = { workspaceId, hasRepo }
  switch (section) {
    case 'about':
      return <WorkspaceAbout {...props} />
    case 'appearance':
      return <WorkspaceAppearance {...props} />
    case 'skills':
      return <WorkspaceSkills {...props} />
    case 'external-tools':
      return <WorkspaceExternalTools workspaceId={workspaceId} />
    case 'voice':
      return <WorkspaceVoice {...props} />
    case 'chats':
      return <WorkspaceChats {...props} />
    case 'terminal-agents':
      return <WorkspaceTerminalAgents {...props} />
    case 'files':
      return <WorkspaceFiles {...props} />
    case 'worktrees':
      return <WorkspaceWorktrees {...props} />
  }
}

export function WorkspaceSkills({ workspaceId }: WorkspaceSectionProps) {
  const t = useT()
  return (
    <div data-anchor="skills">
      <SkillsSettings scope="workspace" workspaceId={workspaceId} />
      <SettingsLink
        className="mt-[18px] text-[14px] font-medium"
        section="ai"
        anchor="global-skills"
      >
        {t('workspaceConfig:skills.global')}
      </SettingsLink>
    </div>
  )
}

export function WorkspaceAppearance({ workspaceId }: WorkspaceSectionProps) {
  const t = useT()
  const config = useWorkspaceConfig(workspaceId)
  const change = useWorkspaceConfigStore((s) => s.change)
  const [previewImage, setPreviewImage] = useState<string | null>(null)
  const [imageMissing, setImageMissing] = useState(false)
  // Joined to a server app: the whole background-image choice is the server's (Always-On
  // Server, Matt 2026-12-09); a full path names a file there, not called missing here.
  // When the server keeps wallpapers for a screen (Remote Works Like Local REQ-037), the
  // choice is marked "On {server}" and the screen in control changes it there; a watching
  // screen, or an older server's, shows it without changing it ("Change this at …").
  const served = useServedSettings()
  const workspace = useAppStore((s) => s.workspaces.find((w) => w.id === workspaceId))
  const joinedServer = useJoinedServerName(workspaceId)
  const serverKeeps = !!joinedServer && served?.workspaceId === workspaceId && !!served.serves?.wallpapers
  const watching = useControlStore((s) => {
    const view = workspace?.rootPath ? s.views[workspace.rootPath] : undefined
    return !!view && !view.inControl && !!view.holderName
  })
  const locked = !!joinedServer && (!serverKeeps || watching)
  const chooseImage = () =>
    void window.electronAPI.openImageDialog(workspaceId).then((image) => {
      if (image)
        void change(workspaceId, { section: 'appearance', value: { backgroundImage: image } })
    })
  useEffect(() => {
    const image = config.appearance.backgroundImage
    if (!image || image.startsWith('builtin:')) {
      setImageMissing(false)
      setPreviewImage(
        BUILTIN_WALLPAPERS.find((wp) => builtinWallpaperPath(wp.id) === image)?.url ?? null
      )
      return
    }
    let active = true
    void window.electronAPI.readCanvasBackgroundImage(image, workspaceId).then((value) => {
      if (active) {
        setImageMissing(value === null)
        setPreviewImage(value)
      }
    })
    return () => {
      active = false
    }
  }, [config.appearance.backgroundImage, workspaceId])
  const gridBackground =
    config.appearance.gridStyle === 'lines'
      ? 'linear-gradient(to right,var(--grid-line) 1px,transparent 1px),linear-gradient(to bottom,var(--grid-line) 1px,transparent 1px)'
      : config.appearance.gridStyle === 'dots'
        ? 'radial-gradient(circle,var(--grid-dot) 1px,transparent 1px)'
        : undefined
  return (
    <div>
      <div
        className="relative w-full h-[120px] overflow-hidden rounded-[10px] border border-subtle mb-6"
        style={{
          backgroundColor: 'var(--canvas-bg)',
          backgroundImage: gridBackground,
          backgroundSize: '20px 20px',
        }}
      >
        {previewImage && (
          <div
            className="absolute inset-0 bg-cover bg-center"
            style={{
              backgroundImage: `url("${previewImage}")`,
              opacity: config.appearance.backgroundImageOpacity,
            }}
          />
        )}
        <div className="absolute left-6 top-[22px] w-[150px] h-[76px] bg-surface-0 rounded-[7px] border border-subtle" />
        <div className="absolute left-[196px] top-[34px] w-[190px] h-[66px] bg-surface-0 rounded-[7px] border border-subtle" />
      </div>
      <div className="border-t border-subtle">
        <SettingRow
          anchor="grid-style"
          label={t('workspaceConfig:appearance.grid.label')}
          description={t('workspaceConfig:appearance.grid.description')}
        >
          <Segmented
            label={t('workspaceConfig:appearance.grid.label')}
            value={config.appearance.gridStyle}
            onChange={(gridStyle) =>
              void change(workspaceId, {
                section: 'appearance',
                value: { gridStyle: gridStyle as typeof config.appearance.gridStyle },
              })
            }
            options={(['dots', 'lines', 'none'] as const).map((value) => ({
              value,
              label: t(`workspaceConfig:appearance.grid.${value}`),
            }))}
          />
        </SettingRow>
        <SettingRow
          stacked
          anchor="background-image"
          label={t('workspaceConfig:appearance.image.label')}
          labelContent={serverKeeps ? <>{t('workspaceConfig:appearance.image.label')}<ServerMark server={joinedServer!} /></> : undefined}
          description={t('workspaceConfig:appearance.image.description')}
        >
          {joinedServer && !serverKeeps && (
            <p data-served-change-at className="m-0 mb-3.5 text-[12.5px] text-[var(--text-muted)]">
              {t('settings:serverSide.changeAt', { server: joinedServer })}
            </p>
          )}
          {imageMissing && !joinedServer && (
            <SettingsNotice
              tone="warning"
              className="!mb-3.5"
              action={
                <SecondaryButton className="shrink-0" onClick={chooseImage}>
                  {t('workspaceConfig:appearance.image.choose')}
                </SecondaryButton>
              }
            >
              <Trans
                ns="workspaceConfig"
                i18nKey="appearance.image.missingPath"
                values={{ path: config.appearance.backgroundImage }}
                components={{ strong: <strong className="font-semibold text-primary" /> }}
              />
            </SettingsNotice>
          )}
          <div className="flex flex-wrap gap-3">
            {[
              { value: '', label: t('workspaceConfig:appearance.image.none'), url: null },
              ...BUILTIN_WALLPAPERS.map((wp) => ({
                value: builtinWallpaperPath(wp.id),
                label: t(wp.nameKey),
                url: wp.url,
              })),
              ...(config.appearance.backgroundImage &&
              !config.appearance.backgroundImage.startsWith('builtin:')
                ? [
                    {
                      value: config.appearance.backgroundImage,
                      label: config.appearance.backgroundImage.split(/[/\\]/).pop()!,
                      url: previewImage,
                    },
                  ]
                : []),
            ].map((tile) => (
              <button
                key={tile.value}
                disabled={locked}
                className={`flex flex-col gap-1.5 w-[120px] text-left text-[12.5px] leading-[15px] disabled:cursor-default ${
                  (!imageMissing || !!joinedServer) && tile.value === config.appearance.backgroundImage
                    ? 'font-semibold text-primary'
                    : 'text-secondary disabled:opacity-50'
                }`}
                aria-pressed={(!imageMissing || !!joinedServer) && tile.value === config.appearance.backgroundImage}
                onClick={() =>
                  void change(workspaceId, {
                    section: 'appearance',
                    value: { backgroundImage: tile.value },
                  })
                }
              >
                <span
                  className="w-[120px] h-[76px] rounded-lg border border-subtle bg-cover bg-center"
                  style={{
                    backgroundColor: 'var(--canvas-bg)',
                    backgroundImage: tile.url ? `url("${tile.url}")` : gridBackground,
                    backgroundSize: tile.url ? 'cover' : '20px 20px',
                    boxShadow:
                      (!imageMissing || !!joinedServer) && tile.value === config.appearance.backgroundImage
                        ? '0 0 0 2px var(--focus-blue)'
                        : undefined,
                  }}
                />
                <span>{tile.label}</span>
              </button>
            ))}
            <button
              className="flex flex-col gap-1.5 w-[120px] text-left text-[12.5px] leading-[15px] text-secondary disabled:opacity-50"
              data-choose-image
              disabled={locked}
              onClick={chooseImage}
            >
              <span className="w-[120px] h-[76px] rounded-lg border border-dashed border-subtle flex items-center justify-center text-muted">
                <Plus size={22} />
              </span>
              <span>{t('workspaceConfig:appearance.image.choose')}</span>
            </button>
          </div>
          {config.appearance.backgroundImage &&
            !config.appearance.backgroundImage.startsWith('builtin:') && (
              <p className="mt-2 text-xs leading-[18px] text-muted">
                <code>{config.appearance.backgroundImage}</code>
              </p>
            )}
        </SettingRow>
      </div>
      {!!config.appearance.backgroundImage && !imageMissing && (
        <SettingRow
          anchor="image-opacity"
          label={t('workspaceConfig:appearance.opacity.label')}
          description={t('workspaceConfig:appearance.opacity.description')}
        >
          <div className="flex items-center gap-2.5">
            <Slider
              value={config.appearance.backgroundImageOpacity}
              min={0}
              max={1}
              step={0.05}
              onChange={(backgroundImageOpacity) =>
                void change(workspaceId, {
                  section: 'appearance',
                  value: { backgroundImageOpacity },
                })
              }
            />
            <span className="text-[13px] font-semibold text-primary w-10 text-right tabular-nums">
              {t('common:format.percent', {
                value: Math.round(config.appearance.backgroundImageOpacity * 100),
              })}
            </span>
          </div>
        </SettingRow>
      )}
    </div>
  )
}

/** Whether agents may search this workspace's past chats. */
export function WorkspaceChats({ workspaceId }: WorkspaceSectionProps) {
  const t = useT()
  const config = useWorkspaceConfig(workspaceId)
  const change = useWorkspaceConfigStore((s) => s.change)
  return (
    <div>
      <div className="border-t border-subtle">
        <SettingRow
          anchor="agents-can-search-past-chats"
          label={t('workspaceConfig:chats.agentSearch.label')}
          description={t('workspaceConfig:chats.agentSearch.description')}
          more={<p>{t('workspaceConfig:chats.agentSearch.more')}</p>}
        >
          <Toggle
            label={t('workspaceConfig:chats.agentSearch.label')}
            checked={config.chats.agentSearch}
            onChange={(agentSearch) => void change(workspaceId, { section: 'chats', value: { agentSearch } })}
          />
        </SettingRow>
      </div>
    </div>
  )
}

export function WorkspaceVoice({ workspaceId, hasRepo = false }: WorkspaceSectionProps) {
  const t = useT()
  const config = useWorkspaceConfig(workspaceId)
  const change = useWorkspaceConfigStore((s) => s.change)
  const workspace = useAppStore((s) => s.workspaces.find((w) => w.id === workspaceId))
  const root = workspace?.rootPath
  const [logExists, setLogExists] = useState(false)
  useEffect(() => {
    if (!root || !isLocalLocator(root)) return
    let active = true
    void window.electronAPI
      .fsProbe(`${root}/${PROJECT_DIR}/voice/turns.jsonl`, workspaceId)
      .then((p) => {
        if (active) setLogExists(p.status === 'ok' && p.isFile)
      })
      .catch(() => {
        if (active) setLogExists(false)
      })
    return () => {
      active = false
    }
  }, [root, workspaceId])
  if (!root) return null
  return (
    <div>
      <div className="border-t border-subtle">
        <SettingRow
          anchor="keep-a-voice-log"
          label={t('workspaceConfig:voice.log.label')}
          description={t(
            !isLocalLocator(root)
              ? 'workspaceConfig:voice.remote'
              : 'workspaceConfig:voice.log.description'
          )}
          more={
            isLocalLocator(root) && (
              <p>
                <Trans
                  ns="workspaceConfig"
                  i18nKey="voice.log.saved"
                  components={{ code: <code /> }}
                />
                {hasRepo && <> {t('workspaceConfig:voice.git')}</>}{' '}
                {t('workspaceConfig:voice.log.off')}
              </p>
            )
          }
        >
          <Toggle
            label={t('workspaceConfig:voice.log.label')}
            disabled={!isLocalLocator(root)}
            checked={isLocalLocator(root) && config.voice.keepLog}
            onChange={(keepLog) =>
              void change(workspaceId, { section: 'voice', value: { keepLog } })
            }
          />
        </SettingRow>
        {isLocalLocator(root) && (
          <div className={!logExists ? 'workspace-row-disabled' : ''}>
            <SettingRow
              anchor="open-log"
              label={t('workspaceConfig:voice.open')}
              description={
                logExists ? t('workspaceConfig:voice.closes') : t('workspaceConfig:voice.none')
              }
            >
              <SecondaryButton
                size="regular"
                disabled={!logExists}
                onClick={() =>
                  void openWorkspaceFile(workspaceId, `${root}/${PROJECT_DIR}/voice/turns.jsonl`)
                }
              >
                {t('workspaceConfig:voice.open')}
              </SecondaryButton>
            </SettingRow>
          </div>
        )}
      </div>
    </div>
  )
}

export function WorkspaceTerminalAgents({ workspaceId, hasRepo = false }: WorkspaceSectionProps) {
  const t = useT()
  const config = useWorkspaceConfig(workspaceId)
  const change = useWorkspaceConfigStore((s) => s.change)
  const workspace = useAppStore((s) => s.workspaces.find((w) => w.id === workspaceId))
  const root = workspace?.rootPath
  const failure = useWorkspaceConfigStore((s) => s.failures[workspaceId])
  const search = useSettingsSearch()
  const showAllStatuses = !search.query || search.matches?.has('show-status')
  const [reinstalling, setReinstalling] = useState(false)
  const [agents, setAgents] = useState<AgentCliHookState[]>([])
  const [reinstalled, setReinstalled] = useState('')
  const [reinstallFailed, setReinstallFailed] = useState(false)
  useEffect(() => {
    if (!root) return
    let active = true
    void inspectAgentCliHooks(root).then((value) => {
      if (active) setAgents(value)
    })
    return () => {
      active = false
    }
  }, [root])
  if (!root) return null
  return (
    <div>
      <section data-anchor="show-status">
        <h4 className="settings-subheading !mt-0">
          {t('workspaceConfig:terminalAgents.status.label')}
        </h4>
        <p className="max-w-[620px] mb-2.5 text-[13px] leading-[19.5px] text-secondary">
          {t('workspaceConfig:terminalAgents.status.description')}
          {hasRepo && <> {t('workspaceConfig:terminalAgents.status.git')}</>}
        </p>
        <div className="rounded-lg bg-surface-2 px-3.5 py-3 mt-1 mb-3.5 text-[13px] leading-[19.5px] text-secondary">
          <dl className="grid grid-cols-[max-content_1fr] gap-x-3.5 gap-y-1.5">
            {HOOK_MODES.map((mode) => (
              <Fragment key={mode}>
                <dt className="font-semibold text-primary">
                  {t(`workspaceConfig:terminalAgents.${mode}`)}
                </dt>
                <dd>{t(`workspaceConfig:terminalAgents.status.modeExplained.${mode}`)}</dd>
              </Fragment>
            ))}
          </dl>
          <p className="mt-2.5">{t('workspaceConfig:terminalAgents.status.modesNote')}</p>
        </div>
        <div className="grid grid-cols-[1fr_150px] border-b border-subtle pb-2 text-xs font-semibold leading-[18px] tracking-[.07em] uppercase text-muted">
          <span>{t('workspaceConfig:terminalAgents.agent')}</span>
          <span>{t('workspaceConfig:terminalAgents.status.label')}</span>
        </div>
        {AGENTS.filter((agent) => showAllStatuses || search.matches?.has(agent.id)).map((agent) => {
          const displayName =
            agent.id === 'pi' ? t('workspaceConfig:terminalAgents.pi') : agent.displayName
          const mode = resolveAgentHookMode(config.terminalAgents.status, agent.id)
          const inspected = agents.find((a) => a.agent.id === agent.id)
          return (
            <div
              key={agent.id}
              data-anchor={agent.id}
              className="grid grid-cols-[1fr_150px] items-center gap-x-5 gap-y-1 py-[11px] border-b border-subtle"
            >
              <span className="text-sm font-medium text-primary">{displayName}</span>
              <Segmented
                label={t('workspaceConfig:terminalAgents.agentStatus', { agent: displayName })}
                value={mode}
                options={(['auto', 'on', 'off'] as const).map((value) => ({
                  value,
                  label: t(`workspaceConfig:terminalAgents.${value}`),
                }))}
                onChange={(value) =>
                  void change(workspaceId, {
                    section: 'terminalAgents',
                    value: { status: { ...config.terminalAgents.status, [agent.id]: value } },
                  })
                }
              />
              {mode === 'auto' && inspected && !inspected.folderPresent && (
                <p className="col-span-2 flex items-start gap-2 text-[12.5px] text-status-waiting">
                  <Warning size={14} className="shrink-0 mt-0.5" />
                  {t(
                    hasRepo
                      ? 'workspaceConfig:terminalAgents.waiting'
                      : 'workspaceConfig:terminalAgents.waitingFolder',
                    { agent: displayName }
                  )}
                </p>
              )}
              {failure?.anchor === agent.id && (
                <p role="alert" className="col-span-2 text-[13px] text-status-failed">
                  {failure.message}
                </p>
              )}
              {mode === 'off' && (
                <p className="col-span-2 text-[12.5px] text-muted">
                  {t('workspaceConfig:terminalAgents.disabled', { agent: displayName })}
                </p>
              )}
            </div>
          )
        })}
      </section>
      <h4 className="settings-subheading">{t('workspaceConfig:terminalAgents.skill')}</h4>
      <div className="border-t border-subtle">
        <SettingRow
          anchor="teach-agents-the-cate-command"
          label={t('workspaceConfig:terminalAgents.teach.label')}
          labelContent={
            <Trans
              ns="workspaceConfig"
              i18nKey="terminalAgents.teach.label"
              components={{ code: <code /> }}
            />
          }
          description={t('workspaceConfig:terminalAgents.teach.description')}
          descriptionContent={
            <Trans
              ns="workspaceConfig"
              i18nKey="terminalAgents.teach.description"
              components={{ code: <code /> }}
            />
          }
          more={
            <>
              {config.terminalAgents.teachCateCommand ? (
                hasRepo && (
                  <>
                    <Trans
                      ns="workspaceConfig"
                      i18nKey="terminalAgents.teach.gitMore"
                      components={{ code: <code /> }}
                    />{' '}
                  </>
                )
              ) : (
                <>{t('workspaceConfig:terminalAgents.teach.off')} </>
              )}
              <Trans
                ns="workspaceConfig"
                i18nKey="terminalAgents.permissions"
                components={{ target: <SettingsLink section="terminal-agents" /> }}
              />
            </>
          }
        >
          <Toggle
            label={t('workspaceConfig:terminalAgents.teach.ariaLabel')}
            checked={config.terminalAgents.teachCateCommand}
            onChange={(teachCateCommand) =>
              void change(workspaceId, { section: 'terminalAgents', value: { teachCateCommand } })
            }
          />
        </SettingRow>
        <div
          className={!config.terminalAgents.teachCateCommand ? 'workspace-row-disabled' : undefined}
        >
          <SettingRow
            anchor="reinstall-skill"
            label={t('workspaceConfig:terminalAgents.reinstall')}
            description={
              !config.terminalAgents.teachCateCommand
                ? t('workspaceConfig:terminalAgents.reinstallDisabled')
                : reinstallFailed
                  ? ''
                  : reinstalled || t('workspaceConfig:terminalAgents.reinstallDescription')
            }
            descriptionTone={reinstalled && !reinstallFailed ? 'success' : 'muted'}
            error={reinstallFailed ? reinstalled : undefined}
          >
            <SecondaryButton
              size="regular"
              disabled={!config.terminalAgents.teachCateCommand || reinstalling}
              onClick={() => {
                setReinstalling(true)
                setReinstallFailed(false)
                void window.electronAPI
                  .skillsReinstallCateCli(root, workspaceId)
                  .then((result) => {
                    setReinstallFailed(!result.ok)
                    setReinstalled(
                      result.ok
                        ? t('workspaceConfig:terminalAgents.reinstalled', {
                            count: result.installedTargets ?? 0,
                          })
                        : result.messageRef
                          ? messageText(result.messageRef)
                          : result.error || t('workspaceConfig:terminalAgents.reinstallFailed')
                    )
                  })
                  .catch(() => {
                    setReinstallFailed(true)
                    setReinstalled(t('workspaceConfig:terminalAgents.reinstallFailed'))
                  })
                  .finally(() => setReinstalling(false))
              }}
            >
              {reinstalling && <CircleNotch size={14} className="animate-spin" />}
              {t(
                reinstalling
                  ? 'workspaceConfig:terminalAgents.reinstalling'
                  : reinstallFailed
                    ? 'workspaceConfig:terminalAgents.tryAgain'
                    : 'workspaceConfig:terminalAgents.reinstall'
              )}
            </SecondaryButton>
          </SettingRow>
        </div>
      </div>
      <div className="mt-6 text-[13px] text-secondary">
        <p className="flex items-start gap-2">
          <Info size={14} className="shrink-0 mt-0.5 text-secondary" />
          {t('workspaceConfig:terminalAgents.after')}
        </p>
      </div>
    </div>
  )
}

export function WorkspaceFiles(props: WorkspaceSectionProps) {
  return <WorkspacePathList {...props} section="files" />
}

export function WorkspaceWorktrees(props: WorkspaceSectionProps) {
  return <WorkspacePathList {...props} section="worktrees" />
}

function WorkspacePathList({
  workspaceId,
  section,
}: WorkspaceSectionProps & { section: 'files' | 'worktrees' }) {
  const t = useT()
  const config = useWorkspaceConfig(workspaceId)
  const change = useWorkspaceConfigStore((s) => s.change)
  const failure = useWorkspaceConfigStore((s) => s.failures[workspaceId])
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    setDraft('')
    setError('')
  }, [section, workspaceId])
  const files = section === 'files'
  const entries = files ? config.files.excluded : config.worktrees.links
  const add = () => {
    if (!files) {
      const entry = checkWorktreeLinkEntry(draft, entries)
      if (!entry) return
      if (entry.problem) {
        setError(t(WORKTREE_LINK_MESSAGES[entry.problem], { name: entry.name }))
        return
      }
    }
    const name = files ? draft.trim() : draft.trim().replace(/[/\\]+$/, '')
    if (!name) return
    if (files) {
      const invalid = !validExclusion(name)
        ? /[*?[\]{}()!]/.test(name)
          ? 'wildcard'
          : 'path'
        : null
      if (invalid || entries.includes(name)) {
        setError(
          t(
            invalid === 'wildcard'
              ? 'workspaceConfig:files.wildcard'
              : invalid
                ? 'workspaceConfig:files.path'
                : 'workspaceConfig:files.duplicate',
            { name }
          )
        )
        return
      }
    }
    void change(
      workspaceId,
      files
        ? { section: 'files', value: { excluded: [...entries, name] } }
        : { section: 'worktrees', value: { links: [...entries, name] } }
    )
    setDraft('')
    setError('')
  }
  return (
    <div data-anchor={files ? 'excluded-folders-and-files' : 'linked-paths'}>
      <h4 className="settings-subheading !mt-0">
        {t(
          files ? 'workspaceConfig:files.excluded.label' : 'workspaceConfig:worktrees.links.label'
        )}
      </h4>
      <p className="text-[13px] text-secondary mt-1">
        {t(
          files
            ? 'workspaceConfig:files.excluded.description'
            : 'workspaceConfig:worktrees.links.description'
        )}
      </p>
      <div
        data-chip-list
        className={`flex flex-wrap gap-2 ${
          files && !entries.length
            ? 'mt-1 mb-[18px]'
            : `mt-3.5 mb-4 ${!files && !entries.length ? 'px-[22px] py-5 rounded-[10px] border border-subtle bg-surface-2' : ''}`
        }`}
      >
        {entries.length ? (
          entries.map((name) => (
            <span
              key={name}
              className="inline-flex items-center h-7 gap-1.5 pl-[11px] pr-1.5 rounded-[7px] border border-subtle bg-surface-3 hover:bg-surface-4 hover:border-strong text-[13px] text-primary"
            >
              <code>{name}</code>
              <button
                className="w-5 h-5 rounded text-muted hover:text-primary hover:bg-hover flex items-center justify-center"
                aria-label={t('workspaceConfig:removeName', { name })}
                onClick={() => {
                  const next = entries.filter((n) => n !== name)
                  void change(
                    workspaceId,
                    files
                      ? { section: 'files', value: { excluded: next } }
                      : { section: 'worktrees', value: { links: next } }
                  )
                }}
              >
                <X size={12} />
              </button>
            </span>
          ))
        ) : files ? (
          <p className="text-[13.5px] leading-[20.25px] text-muted">
            {t('workspaceConfig:files.empty')}
          </p>
        ) : (
          <div>
            <p className="text-sm leading-[21px] font-medium text-primary">
              {t('workspaceConfig:worktrees.emptyTitle')}
            </p>
            <p className="text-[13px] text-muted mt-[3px]">
              {t('workspaceConfig:worktrees.emptyDescription')}
            </p>
          </div>
        )}
      </div>
      <div className="flex items-center gap-2.5 flex-wrap">
        <TextInput
          value={draft}
          invalid={!!error}
          onChange={(value) => {
            setDraft(value)
            setError('')
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') add()
          }}
          placeholder={t(
            files ? 'workspaceConfig:files.placeholder' : 'workspaceConfig:worktrees.placeholder'
          )}
          layoutClassName={`${files ? 'w-[280px]' : 'w-[360px]'} max-w-full px-[11px]`}
          className={error ? '!border-status-failed' : undefined}
        />
        <button
          type="button"
          disabled={!draft.trim()}
          className={draft.trim() ? `${btn.primary} font-semibold` : btn.secondary}
          onClick={add}
        >
          {t('common:actions.add')}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-[12.5px] leading-[18.75px] text-status-failed mt-1.5">
          {error}
        </p>
      )}
      {failure?.anchor === (files ? 'excluded-folders-and-files' : 'linked-paths') && (
        <p role="alert" className="text-[13px] text-status-failed mt-2">
          {failure.message}
        </p>
      )}
      {files ? (
        <>
          <div className="mt-7 border-t border-subtle">
            <SettingRow
              anchor="restore-defaults"
              label={t('workspaceConfig:files.restore')}
              description={t('workspaceConfig:files.restoreDescription')}
            >
              <SecondaryButton
                size="regular"
                disabled={
                  entries.length === FILE_EXCLUSIONS.length &&
                  FILE_EXCLUSIONS.every((name) => entries.includes(name))
                }
                onClick={() =>
                  void change(workspaceId, {
                    section: 'files',
                    value: { excluded: [...FILE_EXCLUSIONS] },
                  })
                }
              >
                {t('workspaceConfig:files.restore')}
              </SecondaryButton>
            </SettingRow>
          </div>
          <p className="text-[13px] text-secondary mt-5">{t('workspaceConfig:files.dotFiles')}</p>
        </>
      ) : (
        <p className="text-[13px] text-secondary mt-6">{t('workspaceConfig:worktrees.after')}</p>
      )}
    </div>
  )
}

export function WorkspaceAbout({
  workspaceId,
  hasRepo,
}: {
  workspaceId: string
  hasRepo: boolean
}) {
  const descriptionId = useId()
  const t = useT()
  const workspace = useAppStore((state) =>
    state.workspaces.find((workspace) => workspace.id === workspaceId)
  )
  const [pulse, setPulse] = useState(false)
  const pulseTimer = useRef<ReturnType<typeof setTimeout>>()
  const [snapshot, setSnapshot] =
    useState<Awaited<ReturnType<typeof window.electronAPI.workspaceAboutGet>>>()
  const [text, setText] = useState('')
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const focused = useRef(false)
  const dirty = useRef(false)
  const latest = useRef(text)
  latest.current = text
  const revision = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const save = useCallback(
    async (value: string) => {
      const writingRevision = revision.current
      const result = await window.electronAPI.workspaceAboutSet(workspaceId, value)
      if (result.ok && writingRevision === revision.current) {
        dirty.current = false
        setSaved(true)
        setTimeout(() => setSaved(false), 2000)
      } else if (!result.ok) setError(t('workspaceConfig:saveFailed'))
    },
    [workspaceId, t]
  )
  useEffect(() => {
    const apply = (next: NonNullable<typeof snapshot>) => {
      setSnapshot(next)
      if (!dirty.current) setText(next.text)
      else if (focused.current && next.text !== latest.current) {
        dirty.current = true
        revision.current++
        clearTimeout(timer.current)
        timer.current = setTimeout(() => void save(latest.current), 500)
      }
    }
    let live = true
    let receivedChange = false
    const off = window.electronAPI.onWorkspaceAboutChanged((event) => {
      if (event.workspaceId === workspaceId) {
        if (!dirty.current && !focused.current && event.value.text !== latest.current) {
          setPulse(true)
          clearTimeout(pulseTimer.current)
          pulseTimer.current = setTimeout(() => setPulse(false), 2300)
        }
        receivedChange = true
        apply(event.value)
      }
    })
    void window.electronAPI.workspaceAboutGet(workspaceId).then((next) => {
      if (live && !receivedChange) apply(next)
    })
    return () => {
      live = false
      off()
      clearTimeout(pulseTimer.current)
    }
  }, [workspaceId, save])

  useEffect(
    () => () => {
      clearTimeout(timer.current)
      if (dirty.current) void window.electronAPI.workspaceAboutSet(workspaceId, latest.current)
    },
    [workspaceId]
  )
  return (
    <div data-anchor="workspace-description">
      <WorkspaceDiagnostics key={workspaceId} workspaceId={workspaceId} />
      {snapshot?.override && (
        <div className="mb-[22px]">
          <SettingsNotice
            tone="warning"
            action={
              <SecondaryButton
                className="shrink-0"
                onClick={() =>
                  void window.electronAPI
                    .workspaceAboutOpen(workspaceId, snapshot.override!)
                    .then((file) => openWorkspaceFile(workspaceId, file))
                }
              >
                {t('workspaceConfig:about.openOverride')}
              </SecondaryButton>
            }
          >
            <Trans
              ns="workspaceConfig"
              i18nKey="about.override"
              components={{
                code: <code />,
                strong: <strong className="font-semibold text-primary" />,
              }}
            />
          </SettingsNotice>
        </div>
      )}
      <div className="flex items-center justify-between h-7 mb-2.5">
        <div className="inline-flex items-center text-sm leading-[21px] font-medium text-primary">
          <label htmlFor={descriptionId}>{t('workspaceConfig:about.label')}</label>
          {saved && (
            <span className="inline-flex items-center gap-1.5 ml-3 text-[12.5px] leading-[18.75px] text-muted">
              <Check size={12} />
              {t('workspaceConfig:about.saved')}
            </span>
          )}
        </div>
        <SecondaryButton
          onClick={() => {
            void window.electronAPI
              .workspaceAboutOpen(workspaceId)
              .then((file) => openWorkspaceFile(workspaceId, file, true))
          }}
        >
          {t('workspaceConfig:about.open')}
        </SecondaryButton>
      </div>
      <textarea
        id={descriptionId}
        data-pulse={pulse || undefined}
        className="block w-full min-h-[260px] px-4 py-3.5 rounded-[9px] border border-subtle bg-surface-5 text-primary text-sm leading-[1.6] placeholder:leading-[1.75] resize-y outline-none focus:border-focus"
        value={text}
        placeholder={t('workspaceConfig:about.placeholder')}
        onChange={(event) => {
          const value = event.target.value
          dirty.current = true
          revision.current++
          setText(value)
          setSaved(false)
          clearTimeout(timer.current)
          timer.current = setTimeout(() => void save(value), 500)
        }}
        onFocus={() => {
          focused.current = true
        }}
        onBlur={() => {
          focused.current = false
          if (dirty.current) {
            clearTimeout(timer.current)
            void save(text)
          }
        }}
      />
      {text.length > 8000 && (
        <p className="text-[13px] text-primary mt-3">{t('workspaceConfig:about.long')}</p>
      )}
      <p className={`text-[13px] text-muted ${text.length > 8000 ? 'mt-2' : 'mt-3'}`}>
        {t(hasRepo ? 'workspaceConfig:about.footerGit' : 'workspaceConfig:about.footer')}
      </p>
      {error && (
        <p role="alert" className="text-[13px] text-status-failed">
          {error}
        </p>
      )}
      {!!snapshot?.also.length && (
        <section className="mt-7">
          <h4 className="settings-subheading !mt-0">{t('workspaceConfig:about.also')}</h4>
          <p className="text-[13px] leading-[19.5px] text-secondary mb-2.5">
            {t('workspaceConfig:about.alsoIntro')}
          </p>
          <div className="rounded-[10px] border border-subtle overflow-hidden">
            {snapshot.also.map((file) => (
              <div
                key={file}
                className="flex items-center gap-3.5 px-4 py-3 bg-surface-1 border-b border-subtle last:border-0"
              >
                <div className="flex-1 min-w-0">
                  <code
                    className="block text-[13px] font-medium text-primary truncate"
                    title={file}
                  >
                    {file.split(/[/\\]/).pop()}
                  </code>
                  <p className="text-[12.5px] text-muted truncate">
                    {instructionPlace(file, workspace?.rootPath, snapshot.home, t)}
                  </p>
                </div>
                <SecondaryButton
                  className="shrink-0"
                  onClick={() =>
                    void window.electronAPI
                      .workspaceAboutOpen(workspaceId, file)
                      .then((target) => openWorkspaceFile(workspaceId, target))
                  }
                >
                  {t('workspaceConfig:navigation.open')}
                </SecondaryButton>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
