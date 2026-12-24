// =============================================================================
// ContextReadout — one view, two lifetimes (Build Spec §B.4, C-2…C-8).
//
// Shows a capture twice: the compact summary for plausibility at a glance and
// the exact prettified JSON, which is authoritative (REQ-026). Nothing here is
// focusable: the three controls suppress focus on mousedown and are not Tab
// stops (REQ-027, INV-06).
// =============================================================================

import { Trans } from 'react-i18next'
import React, { useEffect, useRef, useState } from 'react'
import { Check, Copy, PushPin, Warning, X } from '@phosphor-icons/react'
import type { CaptureRecord } from '../../shared/contextCapture'
import { focusOf } from '../../shared/contextCapture'
import { detectShortcutPlatform, type StoredShortcut } from '../../shared/types'
import { platformKeyLabel } from '../../shared/shortcutPlatform'
import { useResolvedShortcuts } from '../stores/shortcutStore'
import { useT } from '../i18n'
import {
  assemblyMsText,
  capturedStamp,
  crumbsFor,
  envelopeJson,
  focusRow,
  footerText,
  leafTextRow,
  relationsRow,
  renderingRows,
  statementFor,
  tokenizeJson,
  type KvRow,
} from './readoutModel'
import './contextReadout.css'

export type ReadoutLifetime = 'floating' | 'pinned'

interface ContextReadoutProps {
  record: CaptureRecord
  lifetime: ReadoutLifetime
  onPin?: () => void
  onClose?: () => void
  /** Floating only: position overrides applied once the user has dragged the
   *  shell off its anchored position (Build Spec C-1). */
  shellStyle?: React.CSSProperties
  /** Floating only: starts a drag from the header (the host owns the move). */
  onHeaderMouseDown?: (event: React.MouseEvent) => void
}

const COPIED_MS = 1200

/** A key name, not text. */
const ESC_KEY = 'Esc'

/** Every control suppresses focus on mousedown so clicking it never moves
 *  focus or clears a DOM selection beneath (REQ-027 AC3). */
const noFocus = (event: React.MouseEvent): void => { event.preventDefault() }

export function useContextKeyLabels(): { readout: string; copy: string } {
  const shortcuts = useResolvedShortcuts()
  const platform = detectShortcutPlatform()
  return {
    readout: platformKeyLabel(shortcuts.contextReadout, platform),
    copy: platformKeyLabel(shortcuts.contextCopy, platform),
  }
}

/** A key chip (header / meta row) or "(unbound)" text (C-7, Windows). */
export function KeyChip({ label }: { label: string }): React.JSX.Element {
  const t = useT()
  return label ? <span className="cx-keychip" data-testid="context-key-chip">{label}</span> : <span className="cx-unbound">{t('context:readout.unbound')}</span>
}

/** An inline keycap in running text, or "(unbound)". */
export function Keycap({ label }: { label: string }): React.JSX.Element {
  const t = useT()
  return label ? <kbd className="cx-keycap">{label}</kbd> : <span className="cx-unbound">{t('context:readout.unbound')}</span>
}

export function CopyJsonButton({ json }: { json: string }): React.JSX.Element {
  const t = useT()
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const copy = (): void => {
    void navigator.clipboard?.writeText(json).catch(() => { /* clipboard denied — the button still reports */ })
    setCopied(true)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(false), COPIED_MS)
  }
  return (
    <button
      type="button"
      className="cx-copy"
      tabIndex={-1}
      data-testid="context-readout-copy"
      data-copied={copied ? '' : undefined}
      aria-label={t('context:readout.copyJson.label')}
      onMouseDown={noFocus}
      onClick={copy}
    >
      {copied ? <Check size={10} /> : <Copy size={10} />}
      {copied ? t('context:readout.copyJson.copied') : t('context:readout.copyJson.label')}
    </button>
  )
}

function Row({ row }: { row: KvRow }): React.JSX.Element {
  const t = useT()
  return (
    <>
      <div className="cx-kv-key">{row.key}</div>
      <div
        className="cx-kv-value"
        data-sans={row.mono ? undefined : ''}
        data-muted={row.unavailable !== undefined ? '' : undefined}
        title={row.unavailable !== undefined ? undefined : row.value}
      >
        {/* DGAP-001/002: the text clamps (two lines in the summary band); the
            badge is a flex sibling that is never clipped away with it. */}
        <span className="cx-kv-text">{row.unavailable !== undefined ? t('context:readout.unavailable', { reason: row.unavailable }) : row.value}</span>
        {row.truncated && <span className="cx-badge" data-testid="context-truncated-badge">{t('context:readout.truncated')}</span>}
      </div>
    </>
  )
}

/** The bands shared by both lifetimes: summary, rendering, payload, footer. */
export function ReadoutBands({ record, lifetime, keys }: { record: CaptureRecord; lifetime: ReadoutLifetime; keys: { readout: string; copy: string } }): React.JSX.Element {
  const t = useT()
  const { envelope } = record
  const leaf = focusOf(envelope)
  const statement = statementFor(record)
  const json = envelopeJson(envelope)
  const crumbs = crumbsFor(envelope)
  const text = leafTextRow(leaf)
  const relations = relationsRow(leaf)
  const readoutFocused = statement.kind === 'readout-focused'

  return (
    <div className="cx-body">
      <div className="cx-band" data-band="summary">
        <div className="cx-bandlabel">{t('context:readout.bands.summary')}</div>
        {readoutFocused ? (
          <div className="cx-statement" data-warning="" data-testid="context-statement" data-statement="readout-focused">
            <Warning size={13} />
            <div>
              <Trans ns="context" i18nKey="readout.statement.readoutFocused" components={{ b: <b />, br: <br />, readout: <Keycap label={keys.readout} /> }} />
            </div>
          </div>
        ) : (
          <>
            <div className="cx-crumbs" data-testid="context-crumbs">
              {crumbs.map((crumb, index) => (
                <span key={index} className="cx-crumb" data-crumb={crumb.kind} data-focus={crumb.focus ? '' : undefined}>
                  <span className="cx-crumb-kind">{crumb.kind}</span>
                  <span className="cx-crumb-label">{crumb.label}</span>
                </span>
              ))}
            </div>
            {statement.kind === 'no-panel' && (
              <div className="cx-statement" data-testid="context-statement" data-statement="no-panel">
                <div><Trans ns="context" i18nKey="readout.statement.noPanel" components={{ b: <b /> }} /></div>
              </div>
            )}
            {statement.kind === 'nothing-selected' && (
              <div className="cx-statement" data-testid="context-statement" data-statement="nothing-selected">
                <div><Trans ns="context" i18nKey="readout.statement.nothingSelected" values={{ kind: statement.leafKind }} components={{ b: <b /> }} /></div>
              </div>
            )}
            <div className="cx-kv" data-testid="context-summary-rows">
              <Row row={focusRow(leaf)} />
              {text && <Row row={text} />}
              {relations && <Row row={relations} />}
            </div>
          </>
        )}
        <div className="cx-rendering" data-testid="context-rendering">
          <div className="cx-bandlabel">{t('context:readout.bands.rendering')}</div>
          <div className="cx-kv">
            {renderingRows(envelope).map((row) => <Row key={row.key} row={row} />)}
          </div>
        </div>
      </div>
      <div className="cx-band" data-band="payload">
        <div className="cx-bandlabel" data-with-action="">
          {t('context:readout.bands.payload')}
          <CopyJsonButton json={json} />
        </div>
        {/* tabIndex -1: a scrollable element is keyboard-focusable by default in
            Chromium; the readout must never be a Tab stop (INV-06, GAP-009). */}
        <pre className="cx-json" data-testid="context-readout-json" data-scroll-region="true" tabIndex={-1}>
          {tokenizeJson(json).map((token, index) => (
            token.cls === 'plain' ? token.text : <span key={index} data-tok={token.cls}>{token.text}</span>
          ))}
        </pre>
      </div>
      <div className="cx-footer" data-testid="context-readout-footer">
        <span>
          {record.contributorError
            ? <Trans ns="context" i18nKey="readout.footer.summaryWithError" values={{ seq: record.seq, ms: assemblyMsText(record) }} components={{ error: <span className="cx-footer-error" /> }} />
            : footerText(record)}
        </span>
        <span className="cx-spacer" />
        {lifetime === 'floating' && <span><Trans ns="context" i18nKey="readout.footer.close" components={{ esc: <Keycap label={ESC_KEY} /> }} /></span>}
      </div>
    </div>
  )
}

/** The floating readout: header with title, key chip, live stamp, Pin and X. */
export function ContextReadout({ record, lifetime, onPin, onClose, shellStyle, onHeaderMouseDown }: ContextReadoutProps): React.JSX.Element {
  const t = useT()
  const keys = useContextKeyLabels()
  const warn = record.readoutFocused
  return (
    <div
      className={lifetime === 'floating' ? 'cx-shell' : 'cx-panel'}
      data-browser-occluder={lifetime === 'floating' ? '' : undefined}
      data-testid={lifetime === 'floating' ? 'context-readout' : 'context-readout-panel'}
      data-lifetime={lifetime}
      data-seq={record.seq}
      data-window={record.windowId}
      style={lifetime === 'floating' ? shellStyle : undefined}
    >
      {lifetime === 'floating' ? (
        <div className="cx-header" data-testid="context-readout-header" onMouseDown={onHeaderMouseDown}>
          <span className="cx-title">{t('context:readout.title')}</span>
          <KeyChip label={keys.readout} />
          <span className="cx-stamp" data-testid="context-readout-stamp">
            <span className="cx-dot" data-warn={warn ? '' : undefined} />
            {capturedStamp(record.envelope.capturedAt)}
          </span>
          <span className="cx-spacer" />
          <button type="button" className="cx-iconbtn" tabIndex={-1} aria-label={t('context:readout.pin')} onMouseDown={noFocus} onClick={onPin}>
            <PushPin size={16} />
          </button>
          <button type="button" className="cx-iconbtn" tabIndex={-1} aria-label={t('context:readout.close')} onMouseDown={noFocus} onClick={onClose}>
            <X size={16} />
          </button>
        </div>
      ) : (
        <div className="cx-meta" data-testid="context-readout-meta">
          <KeyChip label={keys.readout} />
          <KeyChip label={keys.copy} />
          <span className="cx-stamp">
            <span className="cx-dot" data-warn={warn ? '' : undefined} />
            {capturedStamp(record.envelope.capturedAt)}
          </span>
          <span className="cx-spacer" />
          <span>{t('context:readout.meta.updates')}</span>
        </div>
      )}
      <ReadoutBands record={record} lifetime={lifetime} keys={keys} />
    </div>
  )
}

/** Pinned only: a restored layout with no capture yet (REQ-026 AC6, C-7). */
export function ContextReadoutEmpty(): React.JSX.Element {
  const t = useT()
  const keys = useContextKeyLabels()
  return (
    <div className="cx-panel" data-testid="context-readout-panel" data-lifetime="pinned" data-empty="">
      <div className="cx-empty" data-testid="context-statement" data-statement="no-capture">
        <div className="cx-empty-head">{t('context:readout.empty.head')}</div>
        <div className="cx-empty-body">
          <Trans ns="common" i18nKey="contextReadout.empty" components={{ readout: <Keycap label={keys.readout} />, copy: <Keycap label={keys.copy} /> }} />
        </div>
      </div>
    </div>
  )
}

export type { StoredShortcut }
