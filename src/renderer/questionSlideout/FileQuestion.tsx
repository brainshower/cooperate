import { sourceFileExtensions } from '../../shared/sourceFileExtensions'
import { useEffect, useRef, useState } from 'react'
import { SourceFileMark } from '../ui/SourceFileMark'
import { FolderOpen, Plus } from '@phosphor-icons/react'
import type { SourceFileQuestion } from '../../shared/types'
import { useT } from '../i18n'
import { RecommendedTag } from './QuestionBlock'
import './fileQuestion.css'

type FileMode = 'open' | 'create'
const accessOptions = ['read-write', 'read'] as const
const filename = (path: string) => path.split(/[/\\]/).at(-1)

export function FileAnswerSummary({ selected }: { selected: string[] }) {
  const t = useT()
  const [path, access, mode] = selected
  return <>{filename(path)} · {t(mode === 'create' ? 'context:sourceFile.newSummary' : access === 'read' ? 'context:sourceFile.readSummary' : 'context:sourceFile.writeSummary')}
    <span className="question-file-path">{path}</span></>
}

/** The agent's suggestions that are still there, and the ones that went while the question waited. */
function useSuggestions(file: SourceFileQuestion, existing: (() => Promise<string[]>) | undefined) {
  const given = file.suggestions ?? []
  const [left, setLeft] = useState(given)
  const check = useRef(existing)
  check.current = existing
  const any = given.length > 0
  useEffect(() => {
    if (!any || !check.current) return
    let live = true
    const read = () => { void check.current!().then(found => { if (live) setLeft(current => current.join('\n') === found.join('\n') ? current : found) }, () => {}) }
    read()
    const timer = setInterval(read, 2000)
    return () => { live = false; clearInterval(timer) }
  }, [any])
  return { suggestions: given.filter(path => left.includes(path)), gone: given.filter(path => !left.includes(path)) }
}

export function FileQuestion({ file, existing, inset, selected, onChange, onOpen }: {
  /** How far in its choice rows, and everything else of it, start (QuestionBlock's `questionInset`). */
  inset: { rows: number; text: number }
  existing?(): Promise<string[]>
  file: SourceFileQuestion; selected: string[]; onChange(values: string[]): void; onOpen(): void
}) {
  const t = useT()
  const [answered = '', access = '', mode = 'open'] = selected
  const { suggestions, gone } = useSuggestions(file, existing)
  const went = mode === 'open' && gone.includes(answered)
  // One suggestion is the file until another is chosen; picking its access answers the question.
  const path = (went ? '' : answered) || (suggestions.length === 1 ? suggestions[0] : '')
  const suggested = mode === 'open' && (suggestions.includes(path) || (!path && suggestions.length > 0))
  useEffect(() => { if (went) onChange(['', access, 'open']) })
  const [error, setError] = useState<string>()
  const ods = /\.ods$/i.test(path)
  const writableFormats = file.kind === 'document' || file.kind === 'markdown-folder' ? [] : file.formats.filter(format => !['ods', 'numbers'].includes(format.toLowerCase()))
  const accessFor = (chosen: string) => /\.ods$/i.test(chosen) || file.kind === 'document' ? 'read' : access
  async function choose(nextMode: FileMode) {
    onOpen()
    try {
      const formats = sourceFileExtensions(file.kind, nextMode === 'create' ? writableFormats : file.formats)
      const chosen = await window.electronAPI.chooseSourceFile(file.kind === 'markdown-folder' ? 'folder' : nextMode, formats)
      if (!chosen) return
      const format = filename(chosen)?.split('.').at(-1)?.toLowerCase() ?? ''
      if (format === 'numbers') { setError(t('context:sourceFile.numbers')); return }
      if (file.kind !== 'markdown-folder' && !formats.includes(format ?? '')) { setError(t('context:sourceFile.formats', { formats: formats.join(', ') })); return }
      setError(undefined)
      onChange([chosen, nextMode === 'create' && accessFor(chosen) !== 'read' ? 'read-write' : accessFor(chosen), nextMode])
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
  }

  const identity = (name: string, recommended = false) => <span className="question-file-identity">
    <span className="question-file-name">{filename(name)}{recommended && <>{' '}<RecommendedTag /></>}</span>
    <span className="question-file-path">{name}</span>
  </span>
  const buttons = (first: string) => <div className="question-file-buttons" style={{ marginLeft: inset.text }}>
    <button type="button" onClick={() => void choose('open')}><FolderOpen size={13} aria-hidden />{first}</button>
    <button type="button" disabled={!writableFormats.length} onClick={() => void choose('create')}><Plus size={13} aria-hidden />{t('context:sourceFile.create')}</button>
  </div>

  return <div className="question-file">
    <div className="question-file-label" style={{ marginLeft: inset.text }}>{file.title}</div>
    {suggested && suggestions.length > 1 ? <div className="question-file-suggestions" style={{ marginLeft: inset.text }} role="radiogroup" aria-label={file.title}>
      {suggestions.map((each, index) => <button type="button" role="radio" aria-checked={each === path} key={each} className="question-file-card"
        onClick={() => { onOpen(); setError(undefined); onChange([each, accessFor(each), 'open']) }}>
        <span aria-hidden className="question-file-radio" />{identity(each, index === 0 && each === file.suggestions?.[0])}
      </button>)}
    </div> : path ? <div className="question-file-card" style={{ marginLeft: inset.text }}>
      <SourceFileMark path={path} />
      <div className="question-file-identity">
        <div className="question-file-name">{filename(path)}</div>
        <span className="question-file-path">{path}</span>
        {mode === 'create' && <div className="question-file-tag">{t('context:sourceFile.new')}</div>}
      </div>
      {!suggested && <button type="button" className="question-file-change" onClick={() => void choose(mode === 'create' ? 'create' : 'open')}>{t('context:sourceFile.change')}</button>}
    </div> : null}
    {suggested ? buttons(t('context:sourceFile.another')) : !path && buttons(t('context:sourceFile.open'))}
    {!path && !suggested && gone.length > 0 && <p className="question-file-statement" style={{ marginLeft: inset.text }} role="alert">{t('context:sourceFile.gone', { file: gone.map(filename).join(', ') })}</p>}
    {mode === 'create' ? <div className="question-file-statement" style={{ marginLeft: inset.text }}>{t('context:sourceFile.statement', { extension: file.extensionTitle })}</div>
      : <div className="question-file-access" style={{ marginLeft: inset.rows }} role="radiogroup" aria-label={file.title}>
        {accessOptions.filter(value => (!ods && file.kind !== 'document') || value === 'read').map(value => <button type="button" role="radio" aria-checked={value === access} key={value}
          onClick={() => { onOpen(); onChange([path, value, mode]) }}>
          <span aria-hidden className="question-file-radio" />
          <span>{t(value === 'read' ? 'context:sourceFile.read' : 'context:sourceFile.write')}<small>{value === 'read' ? file.readDescription : file.changeDescription}</small></span>
        </button>)}
      </div>}
    {ods && <p className="question-file-statement" style={{ marginLeft: inset.text }}>{t('context:sourceFile.ods', { file: filename(path) })}</p>}
    {error && <p className="question-file-statement" style={{ marginLeft: inset.text }} role="alert">{error}</p>}
  </div>
}
