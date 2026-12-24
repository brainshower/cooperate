// Open… (Build Spec C-24, REQ-052): what one extension has saved in this
// workspace, by name. The newest change comes first; with several kinds the
// items sit under each kind's plural label, in the order the extension
// declares them; archived items come last, each with Restore. The filter is
// focused when the dialog opens; the arrow keys move, Enter opens, Escape
// closes. An item whose folder is gone is shown muted, as "missing". With
// nothing saved the dialog is its title and one line: no filter.
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ExtensionItemView, ExtensionView } from '../../shared/extensionData'
import { useHostWindow } from '../lib/hostWindow'
import { Modal } from '../ui/Modal'
import { useT } from '../i18n'
import { upperFirst } from './extensionCreateMenu'
import { ExtensionIcon } from './extensionIcon'
import { restoreItem } from './itemActions'

/** One strong edge, no outer ring (Boards 04, 10, 11 `.dlg`). */
const SURFACE = 'rounded-xl bg-surface-1 border border-strong shadow-[0_24px_64px_-12px_var(--shadow-node)]'

export interface OpenItemGroup {
  /** The kind's plural label with a capital, as New ▸ shows a kind ("Pipelines"), "Archived", or null when the list needs no label. */
  label: string | null
  archived: boolean
  items: ExtensionItemView[]
}

const newestFirst = (a: ExtensionItemView, b: ExtensionItemView) => {
  const left = a.updatedAt ?? '', right = b.updatedAt ?? ''
  return left < right ? 1 : left > right ? -1 : a.name.localeCompare(b.name)
}

/** The list as Open… shows it (REQ-052.1). A kind with one item per workspace has its own Open entry and is not listed. */
export function openItemGroups(extension: Pick<ExtensionView, 'itemKinds'>, items: ExtensionItemView[], filter: string, archivedLabel: string): OpenItemGroup[] {
  const listed = extension.itemKinds.filter(kind => !kind.single)
  const wanted = filter.trim().toLowerCase()
  const shown = items.filter(item => !extension.itemKinds.find(kind => kind.kind === item.kind)?.single && (!wanted || item.name.toLowerCase().includes(wanted))).sort(newestFirst)
  const live = shown.filter(item => !item.archived)
  const groups: OpenItemGroup[] = []
  if (listed.length > 1) {
    for (const kind of listed) {
      const of = live.filter(item => item.kind === kind.kind)
      if (of.length > 0) groups.push({ label: upperFirst(kind.plural), archived: false, items: of })
    }
    // What a kind the extension no longer declares left behind still opens.
    const rest = live.filter(item => !listed.some(kind => kind.kind === item.kind))
    if (rest.length > 0) groups.push({ label: null, archived: false, items: rest })
  } else if (live.length > 0) groups.push({ label: null, archived: false, items: live })
  const archived = shown.filter(item => item.archived)
  if (archived.length > 0) groups.push({ label: archivedLabel, archived: true, items: archived })
  return groups
}

export function OpenItemDialog({ workspaceId, extension, onClose, onChoose }: {
  workspaceId: string
  extension: ExtensionView
  onClose: () => void
  /** The user chose an item: open or reveal it. The caller closes the dialog. */
  onChoose: (item: ExtensionItemView) => void
}) {
  const t = useT()
  const titleId = useId()
  const { doc } = useHostWindow()
  const [items, setItems] = useState<ExtensionItemView[] | null>(null)
  const [filter, setFilter] = useState('')
  const [highlighted, setHighlighted] = useState(0)
  const field = useRef<HTMLInputElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)

  const load = useCallback(() => {
    window.electronAPI.extensionItems(workspaceId, extension.id).then(setItems).catch(() => setItems(current => current ?? []))
  }, [workspaceId, extension.id])
  useEffect(() => {
    load()
    // A restore, a rename or an agent's new item shows without reopening the dialog.
    const off = window.electronAPI.onExtensionItemsChanged?.(change => { if (change.workspaceId === workspaceId) load() })
    return () => { off?.() }
  }, [load, workspaceId])
  const groups = useMemo(() => openItemGroups(extension, items ?? [], filter, t('extensions:dialogs.open.archived')), [extension, items, filter, t])
  const rows = useMemo(() => groups.flatMap(group => group.items), [groups])
  const current = Math.min(highlighted, Math.max(rows.length - 1, 0))
  const empty = items !== null && !items.some(item => !extension.itemKinds.find(kind => kind.kind === item.kind)?.single)
  // The filter is drawn once there is something to filter (REQ-052.3); until then the dialog itself holds the keyboard.
  const filterable = items !== null && !empty
  useLayoutEffect(() => { (filterable ? field : frame).current?.focus() }, [filterable])

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); onClose(); return }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (rows.length > 0) setHighlighted((current + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length)
        return
      }
      // Enter on a button (Restore) is that button's.
      if (event.key === 'Enter' && !(event.target instanceof (doc.defaultView ?? window).HTMLButtonElement)) {
        event.preventDefault()
        const item = rows[current]
        if (item) onChoose(item)
      }
    }
    doc.addEventListener('keydown', key, true)
    return () => doc.removeEventListener('keydown', key, true)
  }, [doc, rows, current, onClose, onChoose])
  useEffect(() => {
    const row = list.current?.querySelector('[data-open-item-highlighted]')
    if (row && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' })
  }, [current, rows.length])

  const restore = (item: ExtensionItemView) => {
    const kindLabel = extension.itemKinds.find(kind => kind.kind === item.kind)?.label ?? item.kind
    void restoreItem({ workspaceId, itemId: item.id, name: item.name, kindLabel }).then(load)
  }

  let index = -1
  return <Modal ariaLabelledBy={titleId} onClose={onClose} width={415} zClassName="z-[100010]" bodyClassName="flex min-h-0 flex-1 flex-col pb-2" surfaceClassName={SURFACE} closeOnEscape={false}>
    <div ref={frame} tabIndex={-1} data-extension-open-dialog className="flex min-h-0 flex-1 flex-col outline-none">
      <h3 id={titleId} className="flex shrink-0 items-center gap-2.5 border-b border-subtle px-4 py-3.5 text-[13.5px] font-semibold leading-[1.4] text-primary">
        <ExtensionIcon name={extension.icon} size={16} className="shrink-0" />
        <span className="min-w-0 truncate">{t('extensions:dialogs.open.title', { extension: extension.name })}</span>
      </h3>
      {filterable && <input ref={field} data-open-item-filter value={filter} placeholder={t('extensions:dialogs.open.filter')} aria-label={t('extensions:dialogs.open.filter')}
        onChange={event => { setFilter(event.currentTarget.value); setHighlighted(0) }}
        className="mx-3 mb-1.5 mt-3 box-border h-8 shrink-0 rounded-[7px] border border-strong bg-surface-0 px-2.5 text-[12.5px] text-primary outline-none placeholder:text-muted focus:border-focus-blue" />}
      {empty
        ? <p data-open-item-empty className="px-4 py-3 text-[12.5px] text-muted">{t('extensions:dialogs.open.empty')}</p>
        : <div ref={list} role="listbox" aria-labelledby={titleId} className="min-h-0 flex-1 overflow-y-auto">
          {groups.map(group => <div key={group.archived ? '#archived' : group.label ?? '#items'} role="group" aria-label={group.label ?? undefined}>
            {group.label && <div data-open-item-group className="px-4 pb-1 pt-3 text-[11px] font-semibold text-secondary">{group.label}</div>}
            {group.items.map(item => {
              const at = ++index
              const on = at === current
              const muted = group.archived || item.missing
              return <div key={item.id} role="option" aria-selected={on} data-open-item={item.id} {...(on ? { 'data-open-item-highlighted': '' } : {})}
                {...(group.archived ? { 'data-open-item-archived': '' } : {})} {...(item.missing ? { 'data-open-item-missing': '' } : {})}
                onMouseMove={() => { if (!on) setHighlighted(at) }} onClick={() => onChoose(item)}
                className={`mx-1.5 box-border flex h-[33px] cursor-pointer items-center gap-2.5 rounded-[7px] px-2.5 py-[9px] text-[12.5px] leading-[15px] ${muted ? 'text-muted' : 'text-primary'} ${on ? 'bg-surface-selected' : ''}`}>
                <span className="min-w-0 flex-1 truncate">{item.name}</span>
                {item.missing
                  ? <span className="ml-auto shrink-0 text-[11px] text-muted">{t('extensions:dialogs.open.missing')}</span>
                  : group.archived
                    ? <button type="button" data-open-item-restore onClick={event => { event.stopPropagation(); restore(item) }}
                      className="ml-auto box-border h-[21px] shrink-0 rounded-md border border-strong bg-transparent px-[9px] py-[3px] text-[11px] leading-[13px] text-primary hover:bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--border-focus)]">{t('extensions:menu.restore')}</button>
                    : on && <span data-open-item-hint className="ml-auto shrink-0 text-[11px] text-muted">{t('extensions:dialogs.open.hint')}</span>}
              </div>
            })}
          </div>)}
        </div>}
    </div>
  </Modal>
}
