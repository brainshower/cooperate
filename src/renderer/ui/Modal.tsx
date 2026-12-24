// =============================================================================
// Modal — the shared dialog primitive for Cate.
//
// One chrome for every modal, derived from the Settings window so they all read
// as one family: an opaque surface-1 card with a hairline border, a black ring,
// and a deep shadow, over a dimmed+blurred backdrop. A tinted header bar
// (surface-0/40 under a border) carries the title, optional actions, and close.
//
// Two entry points:
//   • <Modal>      — portaled, centered, with backdrop. The default for dialogs.
//   • <ModalCard>  — the bare card (header + body), no portal/backdrop, for
//                    overlays scoped to a region (e.g. the canvas lock that must
//                    not cover the sidebar) and search palettes that bring their
//                    own positioning.
//
// Shared class tokens (BACKDROP, CARD_SURFACE, btn, inputCls, SEGMENT) are
// exported so even hand-rolled overlays match without a component per element.
// =============================================================================

import { useEffect, useId, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from '@phosphor-icons/react'
import { Tooltip } from './Tooltip'
import { useT } from '../i18n'
import { useHostWindow } from '../lib/hostWindow'

/** Dimmed, blurred backdrop shared by every full-screen modal. */
export const BACKDROP = 'bg-black/50 backdrop-blur-sm'

/** The theme's text colour for every card. `<body>` is `text-white` and
 *  dialogs portal into it, so a card without its own colour would show white
 *  text on the light theme's light surface. */
export const CARD_TEXT = 'text-primary'

/** The card surface every modal/overlay shares (Settings-window chrome). */
export const CARD_SURFACE =
  `rounded-xl bg-surface-1 ${CARD_TEXT} border border-subtle ring-1 ring-black/40 shadow-[0_24px_64px_-12px_var(--shadow-node)]`

// Controls mirror the Settings form components (SettingsComponents.tsx): solid
// surface-5 wells, rounded-md, hairline border, focus-blue ring. Kept here as
// class tokens so modal forms match Settings without importing fixed-width
// settings widgets.

/** Button variants used across modal footers and overlay action rows. */
const secondaryButton = 'inline-flex items-center justify-center gap-1.5 h-8 px-[13px] rounded-[7px] text-[13px] font-medium border border-subtle text-secondary hover:text-primary hover:bg-hover transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)] disabled:opacity-40 disabled:cursor-default'

export const btn = {
  primary:
    'inline-flex items-center justify-center gap-1.5 h-8 px-[13px] rounded-[7px] text-[13px] font-medium bg-primary-fill text-inverse hover:bg-primary-fill-hover hover:opacity-90 transition-[background-color,opacity] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)] disabled:opacity-40 disabled:cursor-default',
  secondary:
    secondaryButton,
  dangerOutline: `${secondaryButton} !text-status-failed !border-[color-mix(in_srgb,var(--status-failed)_45%,transparent)]`,
  ghost:
    'inline-flex items-center justify-center gap-1.5 h-8 px-[13px] rounded-[7px] text-[13px] text-secondary hover:text-primary transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)] disabled:opacity-40',
  danger:
    'inline-flex items-center justify-center gap-1.5 h-8 px-[13px] rounded-[7px] text-[13px] text-muted hover:text-red-400 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)] disabled:opacity-40',
}

/** Form-control surface — the same well Settings inputs use. */
export const inputCls =
  'w-full bg-surface-5 border border-subtle rounded-md px-2.5 py-1.5 text-[13px] text-primary outline-none placeholder:text-muted focus:border-focus-blue transition-colors'

/** Segmented-control container + per-segment classes (active / idle). */
export const SEGMENT = {
  group: 'inline-flex p-0.5 gap-0.5 rounded-md bg-surface-0 border border-subtle',
  seg: (active: boolean): string =>
    `px-3 h-7 rounded text-[12px] font-medium transition-colors ${
      active ? 'bg-surface-5 text-primary shadow-sm' : 'text-muted hover:text-secondary'
    }`,
}

/** Return keyboard focus to wherever it was before this dialog opened. The
 *  active element is captured on the first render — before the dialog's own
 *  autoFocus moves focus — and restored on unmount, but only when focus fell
 *  back to <body> (i.e. the dialog closed without the user deliberately focusing
 *  something else). Without this, closing a dialog/palette leaves focus on
 *  <body> and keyboard shortcuts stop reaching the panel until the user clicks. */
function useRestoreFocusOnUnmount(doc: Document | null = typeof document === 'undefined' ? null : document): void {
  const [previous] = useState<Element | null>(() => doc?.activeElement ?? null)
  useEffect(() => {
    return () => {
      const active = doc?.activeElement ?? null
      // Not `instanceof HTMLElement`: in the Navigator window the element
      // belongs to that window's realm.
      if (
        previous && 'focus' in previous &&
        previous.isConnected &&
        (active === null || active === doc?.body)
      ) {
        (previous as HTMLElement).focus({ preventScroll: true })
      }
    }
  }, [previous, doc])
}

interface PaletteDialogShellProps {
  /** Dismiss when the backdrop (outside the card) is clicked. */
  onClose: () => void
  /** Classes on the inner card (sizing/positioning). CARD_SURFACE is applied. */
  cardClassName: string
  /** Extra props forwarded to the inner card (e.g. data-onboarding). */
  cardProps?: HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string>
  children: ReactNode
  /** Optional detached card rendered as a sibling BELOW the main card (its own
   *  CARD_SURFACE, own stop-propagation), separated by a gap. */
  aside?: ReactNode
  /** Sizing/positioning classes for the aside card. CARD_SURFACE is applied. */
  asideClassName?: string
}

/** Top-anchored palette shell: full-screen dimmed backdrop that closes on an
 *  outside click, wrapping a centered card that stops propagation so clicks
 *  inside don't dismiss. Shared by the Cmd+K palette and palette-style dialogs;
 *  Escape handling stays with each caller. An optional `aside` renders as a
 *  second, detached card beside the main one (the pair is centered as a group). */
export function PaletteDialogShell({
  onClose,
  cardClassName,
  cardProps,
  children,
  aside,
  asideClassName,
}: PaletteDialogShellProps) {
  useRestoreFocusOnUnmount()
  return (
    <div data-browser-occluder className={`fixed inset-0 flex flex-row items-start justify-center gap-2 z-50 ${BACKDROP}`} onClick={onClose}>
      <div
        {...cardProps}
        className={`${cardClassName} ${CARD_SURFACE}`}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
      {aside && (
        <div
          className={`${asideClassName ?? ''} ${CARD_SURFACE}`}
          onClick={(e) => e.stopPropagation()}
        >
          {aside}
        </div>
      )}
    </div>
  )
}

interface ModalCardProps {
  closeLast?: boolean
  /** Header title. Omit (with no icon/actions) to render a headerless card. */
  title?: ReactNode
  /** Id of the title element, so a dialog can be named by it. */
  titleId?: string
  /** Optional leading icon in the header. */
  icon?: ReactNode
  /** Optional controls rendered just left of the close button. */
  headerActions?: ReactNode
  /** Show the header close (X). Defaults to true when a header is present. */
  showClose?: boolean
  onClose?: () => void
  /** Extra classes on the card root (sizing, etc.). */
  className?: string
  /** Classes on the body wrapper. Defaults to a scrollable region. */
  bodyClassName?: string
  /** Replaces the shared card surface (CARD_SURFACE). The card keeps the
   *  theme's text colour (CARD_TEXT) whatever surface is given. */
  surfaceClassName?: string
  children: ReactNode
}

/** Bare card: shared surface + optional header + body. No portal or backdrop —
 *  the caller positions it. */
export function ModalCard({
  title,
  titleId,
  closeLast = false,
  icon,
  headerActions,
  showClose,
  onClose,
  className = '',
  bodyClassName = 'min-h-0 flex-1 overflow-auto',
  surfaceClassName = CARD_SURFACE,
  children,
}: ModalCardProps) {
  const t = useT()
  const hasHeader = title != null || icon != null || headerActions != null
  const close = showClose ?? hasHeader
  return (
    <div className={`relative flex flex-col overflow-hidden ${CARD_TEXT} ${surfaceClassName} ${className}`}>
      {hasHeader && (
        <div className="flex items-center gap-2.5 px-5 h-14 shrink-0 border-b border-subtle bg-[color-mix(in_srgb,var(--surface-0)_40%,transparent)]">
          {icon && <span className="shrink-0 text-secondary">{icon}</span>}
          <span id={titleId} className="flex-1 text-[15px] font-semibold text-primary truncate">{title}</span>
          {headerActions}
          {close && onClose && !closeLast && (
            <Tooltip label={t('common:modal.closeTooltip')}>
              <button
                type="button"
                onClick={onClose}
                className="flex items-center justify-center w-6 h-6 -mr-1 rounded-[10px] text-secondary hover:text-primary hover:bg-hover transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]"
                aria-label={t('common:modal.close')}
              >
                <X size={14} />
              </button>
            </Tooltip>
          )}
        </div>
      )}
      <div className={bodyClassName}>{children}</div>
          {close && onClose && closeLast && (
            <Tooltip label={t('common:modal.closeTooltip')}>
              <button
                type="button"
                onClick={onClose}
                className="flex items-center justify-center absolute top-[14px] right-[16px] w-7 h-7 rounded-lg text-secondary hover:text-primary hover:bg-hover transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]"
                aria-label={t('common:modal.close')}
              >
                <X size={14} />
              </button>
            </Tooltip>
          )}
    </div>
  )
}

interface ModalProps extends Omit<ModalCardProps, 'onClose' | 'className' | 'titleId'> {
  onClose: () => void
  fitWindow?: boolean
  ariaLabelledBy?: string
  /** Card width (px number or CSS string). */
  width?: number | string
  /** Optional fixed card height (px number or CSS string). */
  height?: number | string
  /** Allow a backdrop click to dismiss. Defaults to true. */
  dismissable?: boolean
  /** Close on Escape. Defaults to `dismissable`. Set false when the caller owns
   *  Escape (e.g. to clear a search before closing). */
  closeOnEscape?: boolean
  /** Stacking class (Settings sits above other modals). */
  zClassName?: string
}

/** Portaled, centered modal: dimmed blurred backdrop + entrance + the shared
 *  card. Closes on Escape and backdrop click unless `dismissable={false}`. */
export function Modal({
  onClose,
  width = 360,
  fitWindow = false,
  ariaLabelledBy,
  height,
  dismissable = true,
  closeOnEscape,
  zClassName = 'z-[100000]',
  bodyClassName,
  ...card
}: ModalProps) {
  // Drawn in the window it was opened from (the Navigator's, when opened there).
  const { doc } = useHostWindow()
  useRestoreFocusOnUnmount(doc)
  const escapeCloses = closeOnEscape ?? dismissable
  // A dialog with a title is named by it unless the caller names it.
  const titleId = useId()
  const labelledBy = ariaLabelledBy ?? (card.title != null ? titleId : undefined)
  useEffect(() => {
    if (!escapeCloses) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    doc.addEventListener('keydown', onKey, { capture: true })
    return () => doc.removeEventListener('keydown', onKey, { capture: true })
  }, [onClose, escapeCloses, doc])

  const size: CSSProperties = { width, ...(height != null ? { height } : null) }

  return createPortal(
    <div
      data-browser-occluder
      className={`modal-backdrop-in fixed inset-0 ${zClassName} flex items-center justify-center ${BACKDROP}`}
      onClick={dismissable ? onClose : undefined}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        className={`modal-card-in flex flex-col ${fitWindow ? 'max-w-[calc(100vw-32px)] max-h-[calc(100vh-32px)]' : 'max-w-[92vw] max-h-[90vh]'}`}
        style={size}
        onClick={(e) => e.stopPropagation()}
      >
        <ModalCard {...card} titleId={titleId} onClose={onClose} bodyClassName={bodyClassName} className="flex-1 min-h-0" />
      </div>
    </div>,
    doc.body,
  )
}
