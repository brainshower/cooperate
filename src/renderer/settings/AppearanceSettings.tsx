import { SizeAndTextSettings } from './SizeAndTextSettings'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import ContextMenu from '../shared/ContextMenu'
import { useHostWindow } from '../lib/hostWindow'
import { applyBrandTokens, BRAND } from '../../shared/brand'
import { useT } from '../i18n'
import { useState } from 'react'
import { DotsThree, Upload } from '@phosphor-icons/react'
import { useSettingsStore } from '../stores/settingsStore'
import { SideMark } from './SideMark'
import { SettingRow, Select, SearchableBlock, SecondaryButton, Segmented } from './SettingsComponents'
import type { Theme, ToolbarPosition } from '../../shared/types'
import { validateTheme } from '../../shared/theme'
import {
  BASE_DARK,
  BASE_LIGHT,
  BUILT_IN_THEMES,
  DEFAULT_DARK_THEME_ID,
  DEFAULT_LIGHT_THEME_ID,
} from '../../shared/themes'
import { errorMessage } from '../lib/errorMessage'

// The link names the theme skill's folder by a token; open the filled URL.
const THEME_GUIDE_URL = applyBrandTokens(BRAND.links.themeGuide)

/** Merge a theme's partial app map over its base — used for swatch previews. */
function appColors(theme: Theme): Record<string, string> {
  return { ...(theme.type === 'light' ? BASE_LIGHT : BASE_DARK), ...theme.app }
}

/** Resolve the surface-1 color of the theme currently mapped to a given OS
 *  appearance, so the System card preview matches the real selection (falls
 *  back to the generic base if the mapped theme can't be found). */
function systemSurface(themes: Theme[], id: string, side: 'light' | 'dark'): string {
  const theme = themes.find((t) => t.id === id)
  if (theme) return appColors(theme)['surface-1']
  return (side === 'light' ? BASE_LIGHT : BASE_DARK)['surface-1']
}

/** Ensure an id is unique against the existing theme list, suffixing -2, -3… */
function uniqueId(id: string, taken: Set<string>): string {
  if (!taken.has(id)) return id
  let n = 2
  while (taken.has(`${id}-${n}`)) n++
  return `${id}-${n}`
}

export function AppearanceSettings() {
  const t = useT()
  const { doc } = useHostWindow()
  const [removing, setRemoving] = useState<Theme | null>(null)
  const store = useSettingsStore()
  const customThemes = store.customThemes ?? []
  const activeThemeId = store.activeThemeId
  const isSystem = activeThemeId === 'system'
  const [importError, setImportError] = useState<string | null>(null)

  const allThemes: Theme[] = [...BUILT_IN_THEMES, ...customThemes]

  const handleImport = () => {
    setImportError(null)
    const input = doc.createElement('input')
    input.type = 'file'
    input.accept = '.json,application/json'
    input.multiple = true
    input.onchange = async () => {
      const valid: Theme[] = [],
        failures: string[] = []
      const taken = new Set(
        [...BUILT_IN_THEMES, ...useSettingsStore.getState().customThemes].map((theme) => theme.id)
      )
      for (const file of Array.from(input.files ?? [])) {
        try {
          const parsed = JSON.parse(await file.text())
          for (const candidate of Array.isArray(parsed) ? parsed : [parsed]) {
            const result = validateTheme(candidate)
            if (!result.ok) {
              failures.push(
                t('settings:appearance.theme.importFileError', {
                  file: file.name,
                  reason: result.error.replace(/\.+$/, ''),
                })
              )
              continue
            }
            const theme = { ...result.theme, id: uniqueId(result.theme.id, taken), builtIn: false }
            taken.add(theme.id)
            valid.push(theme)
          }
        } catch (error) {
          failures.push(
            t('settings:appearance.theme.importFileError', {
              file: file.name,
              reason: errorMessage(error, t('settings:appearance.theme.parseFailed')).replace(
                /\.+$/,
                ''
              ),
            })
          )
        }
      }
      if (valid.length)
        store.setSetting('customThemes', [...useSettingsStore.getState().customThemes, ...valid])
      if (failures.length) setImportError(failures.join('\n'))
    }
    input.click()
  }

  const handleExport = (theme: Theme) => {
    const { builtIn: _builtIn, ...exported } = theme
    const blob = new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json' })
    const a = doc.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${theme.id}.${BRAND.pinned.themeFileSuffix}.json`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const handleDelete = (id: string) => {
    store.setSetting(
      'customThemes',
      customThemes.filter((t) => t.id !== id)
    )
    if (activeThemeId === id) store.setSetting('activeThemeId', 'system')
    if (store.systemDarkThemeId === id) store.setSetting('systemDarkThemeId', DEFAULT_DARK_THEME_ID)
    if (store.systemLightThemeId === id)
      store.setSetting('systemLightThemeId', DEFAULT_LIGHT_THEME_ID)
  }

  // Any theme can be used for either OS appearance — it's the user's choice.
  const themeOptions = allThemes.map((t) => ({ value: t.id, label: t.name }))

  return (
    <div>
      <div>
        <SearchableBlock anchor="theme">
          <h4 className="settings-subheading">{t('settings:appearance.theme.title')}</h4>
          <section className="settings-group">
          <div className="settings-row settings-theme-row">
            <div className="flex flex-col">
              <span data-theme-title className="text-sm leading-[21px] font-medium text-primary">
                {t('settings:appearance.theme.title')}
                <SideMark keys={['activeThemeId']} />
              </span>
              <span className="text-[13px] leading-[19.5px] text-muted mt-[3px]">
                {t('settings:appearance.theme.description')}
              </span>
            </div>
            <div className="settings-theme-grid">
              <SystemCard
                active={isSystem}
                lightColor={systemSurface(allThemes, store.systemLightThemeId, 'light')}
                darkColor={systemSurface(allThemes, store.systemDarkThemeId, 'dark')}
                onClick={() => store.setSetting('activeThemeId', 'system')}
              />
              {allThemes.map((theme) => (
                <ThemeCard
                  key={theme.id}
                  theme={theme}
                  active={!isSystem && activeThemeId === theme.id}
                  onClick={() => store.setSetting('activeThemeId', theme.id)}
                  onExport={() => handleExport(theme)}
                  onDelete={theme.builtIn ? undefined : () => setRemoving(theme)}
                />
              ))}
            </div>
          </div>

          {isSystem && (
            <>
              <SettingRow
                anchor="light-appearance"
                label={t('settings:appearance.theme.lightAppearance')}
                description={t('settings:registry.appearance-light-appearance')}
              >
                <Select
                  value={store.systemLightThemeId}
                  onChange={(v) => store.setSetting('systemLightThemeId', v)}
                  options={themeOptions}
                />
              </SettingRow>
              <SettingRow
                anchor="dark-appearance"
                label={t('settings:appearance.theme.darkAppearance')}
                description={t('settings:registry.appearance-dark-appearance')}
              >
                <Select
                  value={store.systemDarkThemeId}
                  onChange={(v) => store.setSetting('systemDarkThemeId', v)}
                  options={themeOptions}
                />
              </SettingRow>
            </>
          )}

          <SettingRow
            anchor="your-own-themes"
            label={t('settings:appearance.theme.ownTitle')}
            description={t('settings:appearance.theme.ownDescription')}
            error={importError || undefined}
          >
            <div className="flex items-center gap-2.5">
              <SecondaryButton
                onClick={handleImport}
                title={t('settings:appearance.theme.importTooltip')}
              >
                <Upload size={11} />
                {t('settings:appearance.theme.import')}
              </SecondaryButton>
              <SecondaryButton
                onClick={() => void window.electronAPI.openExternalUrl(THEME_GUIDE_URL)}
              >
                {t('settings:appearance.theme.createOwn')}
              </SecondaryButton>
            </div>
          </SettingRow>
          </section>
        </SearchableBlock>
      </div>

      <section data-anchor="layout">
        <h4 className="settings-subheading">{t('settings:appearance.layout.title')}</h4>
        <div className="settings-group">
          <SettingRow
            anchor="toolbar-position"
            label={t('settings:appearance.toolbarPosition.label')}
            description={t('settings:appearance.toolbarPosition.description')}
          >
            <Segmented
              label={t('settings:appearance.toolbarPosition.label')}
              value={store.toolbarPosition}
              onChange={(v) => store.setSetting('toolbarPosition', v as ToolbarPosition)}
              options={[
                { value: 'bottom', label: t('settings:appearance.toolbarPosition.bottom') },
                { value: 'right', label: t('settings:appearance.toolbarPosition.right') },
              ]}
            />
          </SettingRow>
        </div>
      </section>

      <SizeAndTextSettings />
      {removing && (
        <ConfirmDialog
          title={t('settings:appearance.theme.removeTitle', { name: removing.name })}
          confirmLabel={t('settings:appearance.theme.removeConfirm')}
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            if (useSettingsStore.getState().customThemes.some((theme) => theme.id === removing.id))
              handleDelete(removing.id)
            setRemoving(null)
          }}
        >
          <p>{t('settings:appearance.theme.removeBody')}</p>
          {activeThemeId === removing.id && (
            <p className="mt-3">{t('settings:appearance.theme.removeActive')}</p>
          )}
          {store.systemDarkThemeId === removing.id && (
            <p className="mt-3">{t('settings:appearance.theme.removeDark')}</p>
          )}
          {store.systemLightThemeId === removing.id && (
            <p className="mt-3">{t('settings:appearance.theme.removeLight')}</p>
          )}
        </ConfirmDialog>
      )}
    </div>
  )
}

// -----------------------------------------------------------------------------
// Cards
// -----------------------------------------------------------------------------

function CardShell({
  active,
  onClick,
  children,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={active}
      onClick={(event) => {
        if (!(event.target as HTMLElement).closest('button, [role="menu"]')) onClick()
      }}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault()
          onClick()
        }
      }}
      className={`group relative flex flex-col gap-[7px] p-2 rounded-[9px] border bg-surface-2 cursor-pointer transition-colors ${
        active
          ? 'border-focus-blue shadow-[0_0_0_1px_var(--focus-blue)]'
          : 'border-subtle hover:bg-hover'
      }`}
    >
      {children}
    </div>
  )
}

function SwatchPreview({ theme }: { theme: Theme }) {
  const t = useT()
  const c = appColors(theme)
  return (
    <div
      className="h-[46px] rounded-md flex items-end justify-between px-2 py-1.5"
      style={{ background: c['surface-1'] }}
    >
      <span className="text-[13px] font-semibold" style={{ color: c['text-primary'] }}>
        {t('settings:appearance.theme.swatch.sample')}
      </span>
      <span className="text-[10px] font-mono" style={{ color: c['focus-blue'] }}>
        {t('settings:appearance.theme.swatch.code')}
      </span>
    </div>
  )
}

function ThemeCard({
  theme,
  active,
  onClick,
  onExport,
  onDelete,
}: {
  theme: Theme
  active: boolean
  onClick: () => void
  onExport: () => void
  onDelete?: () => void
}) {
  const t = useT()
  const [menu, setMenu] = useState<{ x: number; y: number; anchorRight: number } | null>(null)
  return (
    <CardShell active={active} onClick={onClick}>
      <SwatchPreview theme={theme} />
      <div className="flex items-center gap-1.5 min-w-0 pr-3">
        <span className="text-[12.5px] text-primary truncate">{theme.name}</span>
        {!theme.builtIn && (
          <span className="text-[11.5px] text-muted">{t('settings:appearance.theme.yours')}</span>
        )}
        <button
          aria-label={t('settings:appearance.theme.menu', { name: theme.name })}
          onClick={(event) => {
            event.stopPropagation()
            // Right-aligned 4px inside the card, 38px below its top.
            const card = (
              event.currentTarget.closest('[role="button"]') ?? event.currentTarget
            ).getBoundingClientRect()
            setMenu({ x: card.right - 4, y: card.top + 38, anchorRight: card.right - 4 })
          }}
          aria-expanded={!!menu}
          className={`absolute top-3 right-3 w-[22px] h-5 rounded-[5px] flex items-center justify-center ${
            menu
              ? 'bg-surface-4 text-primary'
              : 'text-[#f8fafc] bg-[rgba(15,23,42,.55)] hover:bg-surface-4'
          }`}
        >
          <DotsThree size={16} />
        </button>
      </div>
      {menu && (
        <ContextMenu
          {...menu}
          zIndex={100005}
          label={t('settings:appearance.theme.menu', { name: theme.name })}
          onClose={() => setMenu(null)}
        >
          <button
            role="menuitem"
            onClick={() => {
              setMenu(null)
              onExport()
            }}
          >
            {t('settings:appearance.theme.export')}
          </button>
          {onDelete && (
            <button
              role="menuitem"
              onClick={() => {
                setMenu(null)
                onDelete()
              }}
            >
              {t('settings:appearance.theme.remove')}
            </button>
          )}
        </ContextMenu>
      )}
    </CardShell>
  )
}

function SystemCard({
  active,
  lightColor,
  darkColor,
  onClick,
}: {
  active: boolean
  lightColor: string
  darkColor: string
  onClick: () => void
}) {
  const t = useT()
  return (
    <CardShell active={active} onClick={onClick}>
      <div className="h-[46px] rounded-md overflow-hidden flex">
        <div className="flex-1" style={{ background: lightColor }} />
        <div className="flex-1" style={{ background: darkColor }} />
      </div>
      <span className="text-[12.5px] text-primary truncate">
        {t('settings:appearance.theme.system')}
      </span>
    </CardShell>
  )
}
