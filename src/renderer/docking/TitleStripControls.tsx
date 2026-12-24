import { useCallback, useLayoutEffect, useState } from 'react'
import { DotsThree } from '@phosphor-icons/react'
import type { NativeContextMenuItem } from '../../shared/electron-api'
import { shortcutLabel } from '../../shared/i18n/labels'
import { SHORTCUT_ACTIONS } from '../../shared/types'
import { accelerator } from '../lib/menuKeys'
import { useT } from '../i18n'
import { showHostContextMenu, useHostWindow } from '../lib/hostWindow'
import { HeaderIconButton } from '../panelHeader/HeaderIconButton'
import { fitTitleControls, type TitleControlFit } from './titleStripFit'

function horizontalPadding(element: HTMLElement): number {
  const style = element.ownerDocument.defaultView!.getComputedStyle(element)
  return (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
}

function labelSaving(controls: HTMLElement): number {
  return [...controls.querySelectorAll<HTMLElement>('[data-title-choice-label]')].reduce((sum, label) => {
    const full = label.querySelector<HTMLElement>('[data-title-choice-full]')
    const short = label.querySelector<HTMLElement>('[data-title-choice-short]')
    return sum + (full && short ? full.offsetWidth - short.offsetWidth : 0)
  }, 0)
}

function controlMenu(controls: HTMLElement, folded: boolean) {
  const buttons = [...controls.querySelectorAll<HTMLButtonElement>('button')]
    .filter(button => !button.closest('[data-title-menu-ignore]'))
    .filter(button => folded || !!button.closest('[data-title-overflow-only]'))
  const items: NativeContextMenuItem[] = []
  const submenus = new Map<Element, NativeContextMenuItem[]>()
  buttons.forEach((button, index) => {
    const action = SHORTCUT_ACTIONS.find(id => id === button.dataset.titleAction)
    const label = action ? button.dataset.titleActionLabel ?? shortcutLabel(action) : button.getAttribute('aria-label') ?? button.querySelector('[data-title-choice-full]')?.textContent?.trim() ?? button.textContent?.trim()
    if (!label) return
    const item = { id: String(index), label, accelerator: accelerator(action), enabled: !button.disabled }
    const choices = button.closest('[data-title-choices]')
    const group = choices ?? button.closest('[data-title-submenu]')
    if (group) {
      let options = submenus.get(group)
      if (!options) {
        options = []
        submenus.set(group, options)
        items.push({ label: group.getAttribute('aria-label') ?? undefined, submenu: options })
      }
      options.push(choices ? { ...item, type: 'radio', checked: button.getAttribute('aria-pressed') === 'true' } : item)
    } else if (button.hasAttribute('aria-pressed') && !button.hasAttribute('aria-expanded') && !button.hasAttribute('data-title-command')) {
      items.push({ ...item, type: 'checkbox', checked: button.getAttribute('aria-pressed') === 'true' })
    } else items.push(item)
  })
  return { items, buttons }
}

export function TitleStripControls({ onTarget }: { onTarget: (target: HTMLDivElement | null) => void }) {
  const t = useT()
  const { win } = useHostWindow()
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  const [fit, setFit] = useState<TitleControlFit>('full')
  const [hasControls, setHasControls] = useState(false)
  const [hasMenuOnly, setHasMenuOnly] = useState(false)
  const attach = useCallback((target: HTMLDivElement | null) => { setElement(target); onTarget(target) }, [onTarget])
  useLayoutEffect(() => {
    const bar = element?.closest<HTMLElement>('.dock-tab-bar')
    if (!element || !bar) return
    const update = () => {
      const buttons = [...element.querySelectorAll('button')]
      const main = buttons.some(button => !button.closest('[data-title-overflow-only]'))
      const menuOnly = !!element.querySelector('[data-title-overflow-only] button')
      setHasControls(main)
      setHasMenuOnly(menuOnly)
      const windows = bar.querySelector<HTMLElement>('[data-title-window-buttons]')?.offsetWidth ?? 0
      const marks = [...bar.querySelectorAll<HTMLElement>('[data-title-mark]')].reduce((sum, mark) => sum + mark.offsetWidth, 0)
      const available = bar.clientWidth - horizontalPadding(bar) - windows - marks - 20 - (menuOnly ? 22 : 0)
      const saving = labelSaving(element)
      const full = element.offsetWidth + (element.dataset.short === 'true' ? saving : 0) + 9
      setFit(previous => main ? fitTitleControls(available, full, full - saving, previous) : 'full')
    }
    update()
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update)
    resize?.observe(bar)
    resize?.observe(element)
    const windows = bar.querySelector('[data-title-window-buttons]')
    if (windows) resize?.observe(windows)
    const identity = bar.querySelector('[data-title-identity]')
    if (identity) resize?.observe(identity)
    const mutations = new MutationObserver(update)
    mutations.observe(bar, { childList: true, subtree: true, characterData: true })
    return () => { resize?.disconnect(); mutations.disconnect() }
  }, [element])

  const folded = fit === 'folded'
  const more = folded || hasMenuOnly
  return <div className="contents" data-title-controls-root>
    {hasControls && !folded && <span aria-hidden data-title-divider className="mx-1 h-[14px] w-px shrink-0 bg-[var(--border-strong)]" />}
    <div
      ref={attach}
      data-title-controls
      data-short={fit !== 'full'}
      data-folded={folded}
      aria-hidden={folded || undefined}
      className={`inline-flex h-[22px] w-max shrink-0 items-center gap-1 ${folded ? 'invisible pointer-events-none absolute right-1 top-0 opacity-0' : ''} ${hasControls ? '' : 'absolute'}`}
      onMouseDown={event => event.stopPropagation()}
    />
    {more && <HeaderIconButton
      data-title-overflow
      label={t('canvas:docking.moreControls')}
      onMouseDown={event => event.stopPropagation()}
      onClick={async () => {
        if (!element) return
        const { items, buttons } = controlMenu(element, folded)
        const choice = items.length ? await showHostContextMenu(win, items).catch(() => null) : null
        const button = choice === null ? undefined : buttons[Number(choice)]
        if (button?.isConnected) button.click()
      }}
    ><DotsThree size={14} weight="bold" /></HeaderIconButton>}
  </div>
}
