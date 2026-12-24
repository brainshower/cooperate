import { useEffect, useState } from 'react'
import { create } from 'zustand'
import type { SettingsAttentionItem } from '../../shared/settingsAttention'
import { messageText } from '../../shared/i18n'
import { useT } from '../i18n'
import { useUIStore } from '../stores/uiStore'
import { resolveSectionForScreen } from './settingsSections'

const useItems = create<{ items: SettingsAttentionItem[] }>(() => ({ items: [] }))
let refs = 0
let disconnect: (() => void) | undefined

export function useSettingsAttention() {
  const items = useItems(state => state.items)
  useEffect(() => {
    const api = window.electronAPI?.externalTools
    if (!api?.attentionList || !api.onAttentionChanged) return
    if (++refs === 1) {
      let active = true
      let received = false
      const stop = api.onAttentionChanged(items => { received = true; useItems.setState({ items }) })
      void api.attentionList().then(items => { if (active && !received) useItems.setState({ items }) }).catch(() => {})
      disconnect = () => { active = false; stop() }
    }
    return () => {
      if (--refs === 0) { disconnect?.(); disconnect = undefined }
    }
  }, [])
  return items
}

export function openSettingsAttention(item: SettingsAttentionItem) {
  useUIStore.getState().openSettings({ screen: 'global', section: resolveSectionForScreen('global', item.section) })
}

export function SettingsAttentionDot({ spot }: { spot: 'gear' | 'nav' | 'item' }) {
  const t = useT()
  return <span data-settings-attention-dot={spot} className="settings-attention-dot" aria-hidden="true" title={t('externalTools:attention.needsAttention')} />
}

export function SettingsAttentionNote({ item }: { item: SettingsAttentionItem }) {
  const t = useT()
  const [failed, setFailed] = useState(false)
  return <div className="settings-attention-note" data-settings-attention-note={item.reason}>
    <SettingsAttentionDot spot="item" />
    <span>{messageText(item.message)}{failed && <span role="alert"> {t('externalTools:attention.dismissFailed')}</span>}</span>
    <button type="button" className="external-tools-button" onClick={() => {
      setFailed(false)
      void window.electronAPI.externalTools.dismissAttention(item.id).catch(() => setFailed(true))
    }}>{t('externalTools:attention.gotIt')}</button>
  </div>
}
