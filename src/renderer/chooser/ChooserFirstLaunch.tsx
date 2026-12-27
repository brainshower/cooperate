// =============================================================================
// First launch (Build Spec C-37; REQ-021 AC3, INV-09): with no history the
// launch window asks for a first workspace. No workspace exists while it shows.
// =============================================================================

import { useEffect, useRef } from 'react'
import { FolderOpen, HardDrives, Plus } from '@phosphor-icons/react'
import { useT } from '../i18n'
import { useChooserStore } from './chooserStore'
import { btn } from '../ui/Modal'

/** The column is 640 wide inside its 16 px sides, which narrow windows keep (C-50). */
export function ChooserFirstLaunch({ onNewWorkspace, onAddServer }: { onNewWorkspace: () => void; onAddServer: () => void }) {
  const t = useT()
  const openExisting = useChooserStore(state => state.openExisting)
  const firstRef = useRef<HTMLButtonElement>(null)
  useEffect(() => { firstRef.current?.focus() }, [])
  return (
    <div data-chooser data-chooser-mode="launch" data-chooser-step="first-launch" data-testid="chooser-first-launch" className="mx-auto flex w-full max-w-[672px] flex-col gap-5 px-4 pt-24">
      <h1 className="text-[22px] font-semibold leading-[30px] tracking-[-0.1px] text-primary">{t('workspace:chooser.firstLaunch.title')}</h1>
      <p className="text-[14px] leading-[21px] text-secondary">{t('workspace:chooser.firstLaunch.line')}</p>
      <div className="mt-2 flex flex-col gap-[10px]">
        <button ref={firstRef} type="button" className={`${btn.primary} !h-11 w-full !text-[14px]`} onClick={onNewWorkspace}>
          <Plus size={13} />
          {t('workspace:chooser.newWorkspace')}
        </button>
        <button type="button" className={`${btn.secondary} !h-11 w-full !text-[14px]`} data-testid="workspace-chooser-existing" onClick={openExisting}>
          <FolderOpen size={15} />
          {t('workspace:chooser.openExisting')}
        </button>
        <button type="button" className={`${btn.secondary} !h-11 w-full !text-[14px]`} onClick={onAddServer}>
          <HardDrives size={12} />
          {t('workspace:chooser.addServer')}
        </button>
      </div>
    </div>
  )
}
