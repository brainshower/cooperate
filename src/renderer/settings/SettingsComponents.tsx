import { Tooltip } from '../ui/Tooltip'
// =============================================================================
// Reusable settings form components. Ported from SettingsComponents.swift
// =============================================================================

import { SEGMENT } from '../ui/Modal'
import { useT } from '../i18n'
import { createContext, useContext, useEffect, useState } from 'react'
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'
import { useSettingsSearch, settingsAnchorMatches } from './SettingsSearchContext'
import { ANCHOR_SETTINGS, SideMark, useServerUnreachable } from './SideMark'
import type { AppSettings } from '../../shared/types'

// -----------------------------------------------------------------------------
// SettingRow — label + control layout
// -----------------------------------------------------------------------------

interface SettingRowProps {
  stacked?: boolean
  anchor?: string
  label: string
  labelContent?: ReactNode
  descriptionContent?: ReactNode
  description?: string
  /** `failed` shows an action's failure line in place of the description. */
  descriptionTone?: 'muted' | 'success' | 'failed'
  /** Optional node rendered below the description, still above the row border. */
  hint?: ReactNode
  /** Reference passage shown in a box 10px under the description. */
  more?: ReactNode
  error?: string
  /** Read-only message for a feature that manages its own server connection. */
  unreachableReason?: string
  /** The settings this row changes, for its side mark (REQ-026 AC6); by default found by its anchor. */
  settingKeys?: Array<keyof AppSettings>
  children: ReactNode
}

export const SettingsFeedbackContext = createContext<
  { anchor: string; message: string } | undefined
>(undefined)

export function SettingRow({
  anchor: explicitAnchor,
  stacked,
  label,
  labelContent,
  descriptionContent,
  description,
  descriptionTone,
  hint,
  more,
  error,
  unreachableReason,
  settingKeys,
  children,
}: SettingRowProps) {
  const search = useSettingsSearch()
  const { query, entries } = search
  const t = useT()
  const feedback = useContext(SettingsFeedbackContext)
  const entry = entries?.find(
    (entry) => entry.anchor === explicitAnchor || t(entry.labelKey) === label
  )
  const anchor = explicitAnchor ?? entry?.anchor
  const explanation =
    description ?? (entry ? t(entry.descriptionKey, { action: label }) : undefined)
  const keys = settingKeys ?? (anchor ? ANCHOR_SETTINGS[anchor] : undefined)
  // The server can't be reached: its settings show as last seen, read-only.
  const servedUnreachable = useServerUnreachable(keys)
  const unreachable = unreachableReason ?? servedUnreachable
  if (query && (!anchor || !settingsAnchorMatches(anchor, search))) return null
  return (
    <div
      data-srow
      data-testid={anchor === 'zoom-speed' ? 'zoom-speed-setting' : undefined}
      data-anchor={anchor}
      className={`settings-row ${stacked ? 'settings-row-stacked' : ''}`}
    >
      <div className="flex flex-col min-w-0">
        <span className="text-sm leading-[21px] font-medium text-primary">
          {labelContent ?? highlightSettingsText(label, query)}
          <SideMark keys={keys} />
        </span>
        {explanation && (
          <span
            role={descriptionTone === 'failed' ? 'alert' : undefined}
            className={`text-[13px] leading-[19.5px] ${descriptionTone === 'success' ? 'text-status-working' : descriptionTone === 'failed' ? 'text-status-failed' : 'text-muted'} mt-[3px]`}
          >
            {descriptionContent ?? highlightSettingsText(explanation, query)}
          </span>
        )}
        {more && <div className="settings-row-more">{more}</div>}
        {error && (
          <p role="alert" className="text-[13px] leading-[19.5px] text-status-failed mt-2">
            {error}
          </p>
        )}
        {hint && <div className="mt-2">{hint}</div>}
        {unreachable && (
          <p data-side-unreachable className="text-[13px] leading-[19.5px] text-status-waiting mt-2">
            {unreachable}
          </p>
        )}
        {feedback && feedback.anchor === anchor && (
          <p role="alert" className="text-[13px] text-status-failed mt-2">
            {feedback.message}
          </p>
        )}
      </div>
      <div className="settings-row-control">
        {unreachable ? <fieldset disabled className="contents">{children}</fieldset> : children}
      </div>
    </div>
  )
}

// -----------------------------------------------------------------------------
// SearchableBlock — wraps custom (non-SettingRow) content so it participates
// in registry search through its stable anchor.
// -----------------------------------------------------------------------------

interface SearchableBlockProps {
  anchor?: string
  children: ReactNode
}

export function SearchableBlock({ anchor, children }: SearchableBlockProps) {
  const search = useSettingsSearch()
  if (search.query && (!anchor || !settingsAnchorMatches(anchor, search))) return null
  return (
    <div data-srow data-anchor={anchor}>
      {children}
    </div>
  )
}

// -----------------------------------------------------------------------------
// SecondaryButton — small bordered surface button used across settings sections
// (Add / Save / Import / Restore defaults). Disabled state dims and freezes the
// hover styles so it reads as inert.
// -----------------------------------------------------------------------------

interface SecondaryButtonProps {
  className?: string
  onClick: (event: MouseEvent<HTMLButtonElement>) => void
  disabled?: boolean
  title?: string
  size?: 'small' | 'regular'
  'aria-expanded'?: boolean
  /** The button's name when its text alone is too short, e.g. "Test" in a row of services. */
  'aria-label'?: string
  /** A `data-btn` test hook. */
  dataBtn?: string
  children: ReactNode
}

export function SecondaryButton({
  onClick,
  disabled,
  title,
  'aria-expanded': ariaExpanded,
  'aria-label': ariaLabel,
  dataBtn,
  children,
  className = '',
  size = 'small',
}: SecondaryButtonProps) {
  const button = (
      <button
        data-btn={dataBtn}
        aria-expanded={ariaExpanded}
        aria-label={ariaLabel}
        onClick={onClick}
        disabled={disabled}
        className={`inline-flex items-center justify-center gap-1.5 ${size === 'small' ? 'h-7 px-2.5 text-[12.5px] bg-surface-3' : 'h-8 px-[13px] text-[13px]'} font-medium rounded-[7px] text-secondary hover:text-primary hover:bg-hover border border-subtle disabled:opacity-[.45] disabled:cursor-default disabled:hover:bg-transparent disabled:hover:text-secondary ${className}`}
      >
        {children}
      </button>
  )
  return title ? <Tooltip label={title}>{button}</Tooltip> : button
}

// -----------------------------------------------------------------------------
// Toggle switch
// -----------------------------------------------------------------------------

interface ToggleProps {
  'data-testid'?: string
  disabled?: boolean
  state?: 'manual' | 'blocked' | 'locked'
  label: string
  checked: boolean
  onChange: (value: boolean) => void
}

export function Toggle({ checked, onChange, state, label, disabled, 'data-testid': testId }: ToggleProps) {
  return (
    <button
      role="switch"
      data-testid={testId}
      aria-label={label}
      aria-checked={checked}
      disabled={disabled || state === 'blocked' || state === 'locked'}
      style={
        state
          ? {
              cursor: state === 'blocked' || state === 'locked' ? 'not-allowed' : undefined,
              background:
                state === 'manual'
                  ? 'var(--activity-orange)'
                  : state === 'locked'
                    ? 'var(--surface-5)'
                    : 'var(--surface-6)',
              opacity: state === 'blocked' ? 0.35 : state === 'locked' ? 0.55 : 1,
            }
          : undefined
      }
      onClick={() => onChange(!checked)}
      className={`relative w-9 h-5 rounded-full transition-colors ${
        checked ? 'bg-focus-blue' : 'bg-surface-6'
      }`}
    >
      <div
        style={state === 'locked' ? { background: 'var(--text-muted)' } : undefined}
        className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${
          state === 'manual'
            ? 'translate-x-[10px]'
            : state === 'locked' || (checked && state !== 'blocked')
              ? 'translate-x-[18px]'
              : 'translate-x-0.5'
        }`}
      />
    </button>
  )
}

// -----------------------------------------------------------------------------
// Text input
// -----------------------------------------------------------------------------

// Shared appearance for settings text inputs. Width (`w-48`) and horizontal
// padding (`px-[11px]`) are split out so callers can override just those via
// `layoutClassName` while keeping the surface/border/focus styling identical.
const TEXT_INPUT_LAYOUT = 'w-48 px-[11px]'
const TEXT_INPUT_BASE =
  'bg-surface-5 border border-subtle rounded-[7px] h-8 text-[13px] text-primary placeholder:text-muted focus:border-focus-blue focus:outline-none'

interface TextInputProps {
  ariaDescribedBy?: string
  id?: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  /** Defaults to 'text'. Use 'password' for secrets. */
  type?: 'text' | 'password'
  invalid?: boolean
  ariaLabel?: string
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void
  onBlur?: () => void
  disabled?: boolean
  /**
   * Replaces the default width + horizontal padding (`w-48 px-2`). Use to widen
   * the field (`flex-1`, `w-full`) or shift padding (`pl-7 pr-2`) while keeping
   * the rest of the styling.
   */
  layoutClassName?: string
  /** Extra classes appended after the base (e.g. `font-mono`). */
  className?: string
}

export function TextInput({
  ariaDescribedBy,
  id,
  value,
  onChange,
  placeholder,
  type = 'text',
  invalid,
  ariaLabel,
  onKeyDown,
  onBlur,
  disabled,
  layoutClassName = TEXT_INPUT_LAYOUT,
  className,
}: TextInputProps) {
  return (
    <input
      id={id}
      aria-describedby={ariaDescribedBy}
      type={type}
      aria-invalid={invalid || undefined}
      aria-label={ariaLabel}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
      placeholder={placeholder}
      disabled={disabled}
      className={`${layoutClassName} ${TEXT_INPUT_BASE}${className ? ` ${className}` : ''}`}
    />
  )
}

// -----------------------------------------------------------------------------
// Number input with stepper
// -----------------------------------------------------------------------------

interface NumberInputProps {
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  /** How the value reads while it isn't being edited. */
  format?: (value: number) => string
}

export function NumberInput({
  value,
  onChange,
  min,
  max,
  step = 1,
  format = String,
}: NumberInputProps) {
  // Keep a local draft string so the user can freely clear the field and type
  // intermediate values. We only parse + clamp on commit (blur / Enter), never
  // on every keystroke — otherwise empty input snaps to 0 and partial values
  // get clamped mid-type. Sync the draft from the prop whenever it changes
  // externally (and while not actively editing).
  const [draft, setDraft] = useState(() => format(value))
  const [editing, setEditing] = useState(false)

  useEffect(() => {
    if (!editing) setDraft(format(value))
  }, [value, editing, format])

  const commit = () => {
    setEditing(false)
    const v = Number(draft)
    if (draft.trim() === '' || isNaN(v)) {
      // Revert to the last valid value.
      setDraft(format(value))
      return
    }
    const clamped = Math.min(Math.max(v, min ?? -Infinity), max ?? Infinity)
    setDraft(format(clamped))
    if (clamped !== value) onChange(clamped)
  }

  return (
    <input
      type="number"
      value={draft}
      onFocus={() => setEditing(true)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
      min={min}
      max={max}
      step={step}
      className="w-20 bg-surface-5 border border-subtle rounded-[7px] h-8 px-[11px] text-[13px] text-primary text-center focus:border-focus-blue focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
    />
  )
}

// -----------------------------------------------------------------------------
// Select dropdown
// -----------------------------------------------------------------------------

interface SelectOption {
  value: string
  label: string
  disabled?: boolean
}

/** Options under a heading (`<optgroup>`). */
interface SelectGroup {
  label: string
  options: SelectOption[]
}

interface SelectProps {
  value: string
  onChange: (value: string) => void
  options: SelectOption[]
  /** Shown after `options`, each under its own heading. */
  groups?: SelectGroup[]
  ariaLabel?: string
  disabled?: boolean
  /** Widens the shipped look to its column (`w-full`), for a select laid out in a grid. */
  fill?: boolean
  /** Shown over the closed select in place of the chosen option's text (the option keeps its own). */
  shownValue?: string
}

export function Select({ value, onChange, options, groups, ariaLabel, disabled, fill, shownValue }: SelectProps) {
  const option = (opt: SelectOption) => (
    <option
      disabled={opt.disabled}
      key={opt.value}
      value={opt.value}
      className="bg-surface-5 text-primary"
    >
      {opt.label}
    </option>
  )
  const select = (
    <select
      aria-label={ariaLabel}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      className={`bg-surface-5 border border-subtle rounded-[7px] h-8 px-[11px] text-[13px] text-primary focus:border-focus-blue focus:outline-none cursor-pointer min-w-[150px] disabled:cursor-default${fill ? ' w-full' : ''}`}
    >
      {options.map(option)}
      {groups?.map((group) => (
        <optgroup key={group.label} label={group.label}>
          {group.options.map(option)}
        </optgroup>
      ))}
    </select>
  )
  if (shownValue === undefined) return select
  return (
    <span className={`relative ${fill ? 'block' : 'inline-block'}`}>
      {select}
      {/* Covers the chosen option's text inside the border and before the arrow. */}
      <span
        aria-hidden
        data-select-shown
        className="pointer-events-none absolute left-px top-px bottom-px right-[26px] flex items-center pl-[10px] rounded-l-[6px] bg-surface-5 text-[13px] text-primary truncate"
      >
        <span className="truncate">{shownValue}</span>
      </span>
    </span>
  )
}

// -----------------------------------------------------------------------------
// Slider
// -----------------------------------------------------------------------------

interface SliderProps {
  onCommit?: () => void
  ariaLabel?: string
  width?: number
  value: number
  onChange: (value: number) => void
  min: number
  max: number
  step: number
}

export function Slider({
  value,
  onChange,
  min,
  max,
  step,
  onCommit,
  ariaLabel,
  width,
}: SliderProps) {
  return (
    <input
      type="range"
      aria-label={ariaLabel}
      onPointerUp={onCommit}
      onKeyUp={onCommit}
      onBlur={onCommit}
      style={width ? { width } : undefined}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      min={min}
      max={max}
      step={step}
      className="w-32 h-1.5 bg-surface-6 rounded-full appearance-none cursor-pointer accent-focus-blue [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-focus-blue"
    />
  )
}

export function Segmented({
  value,
  options,
  onChange,
  label,
}: {
  value: string
  options: ReadonlyArray<{ value: string; label: string; disabled?: boolean }>
  onChange: (value: string) => void
  label: string
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={`${SEGMENT.group} shrink-0`}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          disabled={option.disabled}
          role="radio"
          aria-checked={option.value === value}
          onClick={() => onChange(option.value)}
          className={`${SEGMENT.seg(option.value === value)} disabled:opacity-[.45] disabled:cursor-default`}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

/** Multipliers always show one decimal ("1.0×"); finer steps keep their digits. */
function formatMultiplier(value: number): string {
  return Number.isInteger(value) ? value.toFixed(1) : String(value)
}

/** A fixed-width stepper with a value that can also be edited directly. */
export function Stepper({
  value,
  onChange,
  min = -Infinity,
  max = Infinity,
  step = 1,
  unit = '',
  label,
}: NumberInputProps & { unit?: string; label: string }) {
  const change = (direction: number) =>
    onChange(Math.min(max, Math.max(min, Number((value + direction * step).toFixed(3)))))
  return (
    <div className="settings-stepper" data-unit={unit} role="group" aria-label={label}>
      <button
        type="button"
        aria-label={`${label} −`}
        disabled={value <= min}
        onClick={() => change(-1)}
      >
        −
      </button>
      <span>
        <NumberInput
          value={value}
          onChange={onChange}
          min={min}
          max={max}
          step={step}
          format={unit === '×' ? formatMultiplier : undefined}
        />
        {unit}
      </span>
      <button
        type="button"
        aria-label={`${label} +`}
        disabled={value >= max}
        onClick={() => change(1)}
      >
        +
      </button>
    </div>
  )
}

export function Checkbox({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <input
      className="settings-checkbox"
      type="checkbox"
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onChange={(event) => onChange(event.target.checked)}
    />
  )
}

export function highlightSettingsText(value: string, query: string): ReactNode {
  const terms = query.trim().split(/\s+/).filter(Boolean)
  if (!terms.length) return value
  const pattern = terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const matches = new RegExp(`(${pattern})`, 'ig')
  return value.split(matches).map((part, index) =>
    index % 2 ? (
      <mark key={index} className="settings-mark">
        {part}
      </mark>
    ) : (
      part
    )
  )
}
