import { ArrowClockwise, CaretRight, Minus, Plus } from '@phosphor-icons/react'
import { SettingsSheet, SheetSection } from '../panelHeader/SettingsSheet'
import { HeaderIconButton } from '../panelHeader/HeaderIconButton'
import { useBrowserStore } from '../stores/browserStore'
import { useUIStore } from '../stores/uiStore'
import { BrowserFavicon } from './BrowserFavicon'
import { faviconForUrl } from './browserUrl'
import { useT } from '../i18n'

export function BrowserSettingsSheet({ onNavigate, onOpenPasswordManager, zoomPercent, onZoomOut, onZoomIn, onZoomReset, onClose, fill = false, remote = false }: {
  onNavigate: (url: string) => void; onOpenPasswordManager: () => void; zoomPercent: number
  onZoomOut: () => void; onZoomIn: () => void; onZoomReset: () => void; onClose: () => void; fill?: boolean
  /** A remote workspace's panel: a bookmark's own icon URL would be fetched by
   *  this window, from this computer (phase 23 INV-03), so it shows the globe. */
  remote?: boolean
}) {
  const bookmarks = useBrowserStore(state => state.bookmarks)
  const t = useT()
  return <SettingsSheet title={t('panels:browser.settingsSheet.title')} closeLabel={t('panels:browser.settingsSheet.close')} accent="var(--panel-browser)" fill={fill} onClose={onClose}>
    <SheetSection title={t('panels:browser.settingsSheet.zoom')}>
      <div className="flex h-[30px] items-center gap-1 text-[11.5px] text-primary">
        <span className="flex-1">{t('panels:browser.settingsSheet.pageZoom')}</span>
        <HeaderIconButton label={t('panels:browser.settingsSheet.zoomOut')} onClick={onZoomOut} disabled={zoomPercent <= 25}><Minus size={13} /></HeaderIconButton>
        <output className="w-[44px] rounded-[6px] border border-subtle bg-surface-0 px-[7px] py-[3px] text-right">{zoomPercent}</output><span className="text-[10.5px] text-muted">%</span>
        <HeaderIconButton label={t('panels:browser.settingsSheet.zoomIn')} onClick={onZoomIn} disabled={zoomPercent >= 500}><Plus size={13} /></HeaderIconButton>
        <HeaderIconButton label={t('panels:browser.settingsSheet.resetZoom')} onClick={onZoomReset}><ArrowClockwise size={13} /></HeaderIconButton>
      </div>
    </SheetSection>
    <SheetSection title={t('panels:browser.settingsSheet.bookmarks')}>
      {bookmarks.length === 0 && <p className="text-[11.5px] text-muted">{t('panels:browser.settingsSheet.noBookmarks')}</p>}
      {bookmarks.map(bookmark => <button key={bookmark.url} title={bookmark.url} className="flex h-[28px] w-full items-center gap-[7px] text-left text-[11.5px] text-primary" onClick={() => onNavigate(bookmark.url)}><BrowserFavicon src={remote ? undefined : faviconForUrl(bookmark.url)} size={12} /><span className="truncate">{bookmark.title || bookmark.url}</span></button>)}
    </SheetSection>
    <SheetSection title={t('panels:browser.settingsSheet.links')} hideHeading>
      <button className="flex h-[28px] w-full items-center text-[11.5px] text-primary" onClick={onOpenPasswordManager}><span className="flex-1 text-left">{t('panels:browser.settingsSheet.passwords')}</span><CaretRight className="text-muted" size={13} /></button>
      <button
        className="flex h-[28px] w-full items-center text-[11.5px] text-primary"
        onClick={() => useUIStore.getState().openSettings({ screen: 'global', section: 'browser' })}
      >
        <span className="flex-1 text-left">{t('panels:browser.settingsSheet.browserSettings')}</span>
        <CaretRight className="text-muted" size={13} />
      </button>
    </SheetSection>
  </SettingsSheet>
}
