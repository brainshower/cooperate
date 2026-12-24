import { clampScale, stepScale, scalePercent } from '../lib/scale'
import { useEffect, useState } from 'react'
import { useSettingsStore } from '../stores/settingsStore'
import { useT } from '../i18n'
import { IS_MAC } from '../lib/platform'
import { useHostWindow } from '../lib/hostWindow'
import { useSettingsSearch } from './SettingsSearchContext'
import { SettingsNotice } from './SettingsNotice'
import { FontPicker } from './FontPicker'
import { SettingRow, Stepper, Slider } from './SettingsComponents'
const TEXT_SCALE_KEYS = ['tabTextScale', 'canvasTextScale'] as const
const SLIDER_WIDTH = 140
const SLIDER_THUMB = 12
const SCALE_MIN = 0.5
const SCALE_MAX = 2
const SIZE_BUTTON =
  'w-7 h-7 rounded-lg border border-subtle bg-surface-5 text-secondary text-base hover:bg-hover disabled:opacity-[0.35]'
function InterfaceSlider() {
  const t = useT()
  const { win } = useHostWindow()
  const value = useSettingsStore((state) => state.uiScale)
  const [draft, setDraft] = useState(value)
  const [dragging, setDragging] = useState(false)
  useEffect(() => setDraft(value), [value])
  useEffect(() => {
    if (!dragging) return
    const end = () => setDragging(false)
    win.addEventListener('pointerup', end, true)
    win.addEventListener('pointercancel', end, true)
    return () => {
      win.removeEventListener('pointerup', end, true)
      win.removeEventListener('pointercancel', end, true)
    }
  }, [dragging, win])
  const share =
    (Math.min(SCALE_MAX, Math.max(SCALE_MIN, draft)) - SCALE_MIN) / (SCALE_MAX - SCALE_MIN)
  const commit = () => {
    if (draft !== useSettingsStore.getState().uiScale)
      useSettingsStore.getState().setSetting('uiScale', clampScale(draft))
  }
  return (
    <div className="flex items-center gap-2.5">
      <button
        className={SIZE_BUTTON}
        aria-label={t('common:actions.interfaceSmaller')}
        disabled={value <= 0.5}
        onClick={() => useSettingsStore.getState().setSetting('uiScale', stepScale(value, -1))}
      >
        −
      </button>
      <div className="relative flex" onPointerDown={() => setDragging(true)}>
        <Slider
          ariaLabel={t('settings:appearance.uiScale.label')}
          min={SCALE_MIN}
          max={SCALE_MAX}
          step={0.1}
          width={SLIDER_WIDTH}
          value={draft}
          onChange={setDraft}
          onCommit={commit}
        />
        {dragging && (
          <span
            className="settings-slider-bubble"
            aria-hidden
            style={{ left: SLIDER_THUMB / 2 + share * (SLIDER_WIDTH - SLIDER_THUMB) }}
          >
            {scalePercent(draft)}
          </span>
        )}
      </div>
      <button
        className={SIZE_BUTTON}
        aria-label={t('common:actions.interfaceBigger')}
        disabled={value >= 2}
        onClick={() => useSettingsStore.getState().setSetting('uiScale', stepScale(value, 1))}
      >
        +
      </button>
      <span className="min-w-[44px] text-right text-[13px] font-semibold tabular-nums">
        {scalePercent(draft)}
      </span>
    </div>
  )
}
export function SizeAndTextSettings() {
  const t = useT()
  const store = useSettingsStore()
  const { query } = useSettingsSearch()
  return (
    <section data-anchor="size-and-text">
      <h4 className="settings-subheading">{t('settings:appearance.sizeAndText')}</h4>
      <div className="settings-group">
      <SettingRow
        anchor="interface-size"
        label={t('settings:appearance.uiScale.label')}
        description={t('settings:appearance.uiScale.description')}
      >
        <InterfaceSlider />
      </SettingRow>
      {TEXT_SCALE_KEYS.map((key) => {
        const label = t(
          key === 'tabTextScale'
            ? 'settings:appearance.tabTextSize.label'
            : 'settings:appearance.canvasTextSize.label'
        )
        return (
          <SettingRow
            key={key}
            anchor={key === 'tabTextScale' ? 'text-size-in-tabs' : 'text-size-on-the-canvas'}
            label={label}
            description={t(
              key === 'tabTextScale'
                ? 'settings:appearance.tabTextSize.description'
                : 'settings:appearance.canvasTextSize.description'
            )}
          >
            <Stepper
              label={label}
              value={Math.round(store[key] * 100)}
              onChange={(value) => store.setSetting(key, value / 100)}
              min={50}
              max={200}
              step={10}
              unit="%"
            />
          </SettingRow>
        )
      })}
      <SettingRow
        anchor="editor-font"
        label={t('settings:appearance.font.editor')}
        description={t('settings:appearance.editorFontFamily.description')}
      >
        <FontPicker
          label={t('settings:appearance.font.editor')}
          value={store.editorFontFamily}
          onChange={(value) => store.setSetting('editorFontFamily', value)}
        >
          <Stepper
            label={t('settings:appearance.font.editor')}
            value={store.editorFontSize}
            onChange={(value) => store.setSetting('editorFontSize', value)}
            min={8}
            max={32}
            unit="px"
          />
        </FontPicker>
      </SettingRow>
      <SettingRow
        anchor="markdown-preview-text-size"
        label={t('settings:appearance.markdownPreviewFontSize.label')}
        description={t('settings:appearance.markdownPreviewFontSize.description')}
      >
        <Stepper
          label={t('settings:appearance.markdownPreviewFontSize.label')}
          value={store.markdownPreviewFontSize}
          onChange={(value) => store.setSetting('markdownPreviewFontSize', value)}
          min={8}
          max={32}
          unit="px"
        />
      </SettingRow>
      <SettingRow
        anchor="terminal-font"
        label={t('settings:appearance.font.terminal')}
        description={t('settings:appearance.terminalFontFamily.description')}
      >
        <FontPicker
          label={t('settings:appearance.font.terminal')}
          value={store.terminalFontFamily}
          onChange={(value) => store.setSetting('terminalFontFamily', value)}
        >
          <Stepper
            label={t('settings:appearance.font.terminal')}
            value={store.terminalFontSize || 13}
            onChange={(value) => store.setSetting('terminalFontSize', value)}
            min={8}
            max={32}
            unit="px"
          />
        </FontPicker>
      </SettingRow>
      </div>
      {IS_MAC && !query && (
        <SettingsNotice className="settings-mac-text mt-[22px]" tone="neutral" icon={<></>}>
          {t('settings:appearance.macText')}
        </SettingsNotice>
      )}
    </section>
  )
}
