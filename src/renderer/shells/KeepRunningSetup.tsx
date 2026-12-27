// Explains how to allow connections when Quit and Keep Server Running is chosen while they
// are off. Mounted for the window's whole life: the menu item also works at the chooser.
import { useEffect, useState } from 'react'
import { useT } from '../i18n'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { useUIStore } from '../stores/uiStore'

export function KeepRunningSetup() {
  const t = useT()
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const stop = window.electronAPI.onKeepRunningSetup?.(() => setOpen(true))
    void window.electronAPI.keepRunningSetupWanted?.().then(wanted => { if (wanted) setOpen(true) }).catch(() => {})
    return stop
  }, [])
  if (!open) return null

  return (
    <ConfirmDialog
      variant="primary"
      title={t('main:menu.app.allowConnections')}
      confirmLabel={t('main:menu.app.openSettings')}
      onCancel={() => setOpen(false)}
      onConfirm={() => {
        setOpen(false)
        useUIStore.getState().openSettings({ screen: 'global', section: 'general', anchor: 'let-other-computers-connect' })
      }}
    >
      <p>{t('main:menu.app.allowConnectionsDetail')}</p>
      <p className="mt-3 text-primary">{t('main:menu.app.allowConnectionsStep', { setting: t('settings:general.serve.label') })}</p>
    </ConfirmDialog>
  )
}
