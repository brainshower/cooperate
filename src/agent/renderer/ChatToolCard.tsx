import { useMemo, useState } from 'react'
import type { ToolMessage } from './codingStore'
import { deriveDiff } from './codingStore'
import { prettyArgs } from './chatShared'
import { DiffView } from './ChatDiffView'
import { ToolActivityRow, OpenActivityFileLink } from './ToolActivityRow'
import { ActivitySearchResults } from './ActivitySearchResults'
import { useT } from '../../renderer/i18n'
import type { ToolFailureDiagnostic } from '../../shared/externalTools/types'

function stripCatN(text: string): string {
  return text
    .split('\n')
    .map((line) => line.match(/^\s*\d+\t(.*)$/)?.[1] ?? line)
    .join('\n')
}

export function CodePreview({
  text,
  startLine = 1,
  maxLines = 200,
}: {
  text: string
  startLine?: number
  maxLines?: number
}) {
  const t = useT()
  const lines = text.split('\n')
  const shown = lines.slice(0, maxLines)
  return (
    <div className="max-h-[280px] overflow-auto font-mono text-[11px] leading-snug select-text cursor-text">
      {shown.map((line, index) => (
        <div key={index} className="flex">
          <span className="w-5 shrink-0 select-none pr-1.5 text-right text-muted/40">
            {startLine + index}
          </span>
          <span className="flex-1 whitespace-pre-wrap break-words text-primary/85">
            {line || ' '}
          </span>
        </div>
      ))}
      {lines.length > maxLines && (
        <div className="mt-1 pl-5 text-[10.5px] text-muted">
          {t('chat:tool.codePreview.moreLines', { count: lines.length - maxLines })}
        </div>
      )}
    </div>
  )
}

export { AskUserToolView } from './AskUserToolView'

function ToolFailureDetails({ diagnostic }: { diagnostic: ToolFailureDiagnostic }) {
  const t = useT()
  const { stage, kind, httpStatus, mcpCode, providerCode, networkCode, reference } = diagnostic
  return <div className="space-y-0.5 text-[11px] text-muted" data-mcp-failure-details>
    <div>{t(`externalTools:diagnostic.stage.${stage}`)} · {t(`externalTools:diagnostic.kind.${kind}`)}</div>
    {httpStatus !== undefined && <div>{t('externalTools:diagnostic.httpStatus', { status: httpStatus })}</div>}
    {mcpCode !== undefined && <div>{t('externalTools:diagnostic.mcpCode', { code: mcpCode })}</div>}
    {networkCode && <div>{t('externalTools:diagnostic.networkCode', { code: networkCode })}</div>}
    {providerCode && <div>{t('externalTools:diagnostic.providerCode', { code: providerCode })}</div>}
    <div><strong className="font-medium">{t('externalTools:diagnostic.reference')} </strong>
      <code className="break-all">{reference}</code></div>
  </div>
}

export function ToolCard({ msg, shimmer }: { msg: ToolMessage; shimmer?: boolean }) {
  const name = msg.name.toLowerCase()
  const isBash = name === 'bash' || name === 'shell' || name === 'run_terminal_command'
  const isRead = name === 'read' || name === 'view'
  const isWrite = name === 'write'
  const diff = useMemo(
    () => (isWrite ? undefined : msg.diff ?? deriveDiff(msg.name, msg.args, msg.result)),
    [isWrite, msg.args, msg.diff, msg.name, msg.result],
  )
  const [expanded, setExpanded] = useState(false)
  const liveOutput = msg.status === 'running' ? msg.partialText : undefined
  const args = (msg.args ?? {}) as Record<string, unknown>
  const writeContent = isWrite
    ? ((args.content as string) ?? (args.text as string) ?? '')
    : ''
  const readBody = isRead && msg.result ? stripCatN(msg.result) : ''
  // PPTX Presentations REQ-017 AC6: a deck tool's row never shows its script,
  // log lines or full paths, so it doesn't expand; the row itself says what
  // happened, and why when it failed.
  const isDeckTool = name.startsWith('pptx_')
  const diagnostic = msg.externalTool?.diagnostic
  const hasDetails = !isDeckTool && (
    !!diff ||
    !!writeContent ||
    !!readBody ||
    !!msg.result ||
    !!liveOutput ||
    !!msg.error ||
    !!diagnostic ||
    msg.args != null)

  if (isBash) {
    const output = liveOutput ?? msg.result ?? ''
    const hasOutput = !!output || !!msg.error
    return (
      <div className="text-[12px] cate-fade-in" data-tool-name={name}>
        <ToolActivityRow msg={msg} shimmer={shimmer} expanded={expanded} onToggle={hasOutput ? () => setExpanded(value => !value) : undefined} />
        {expanded && hasOutput && (
          <div className="mt-1 max-h-[280px] overflow-auto activity-detail font-mono text-[11px] leading-snug select-text cursor-text">
            <pre className="whitespace-pre-wrap break-words text-primary/80">{output}</pre>
            {msg.error && <pre className="whitespace-pre-wrap break-words text-danger">{msg.error}</pre>}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="text-[12px] cate-fade-in" data-tool-name={name} data-tool-status={msg.status}>
      <ToolActivityRow msg={msg} shimmer={shimmer} expanded={expanded} onToggle={hasDetails ? () => setExpanded(value => !value) : undefined} />
      {expanded && hasDetails && (
        <div className="mt-1 space-y-1.5 activity-detail select-text cursor-text">
          {diagnostic && <ToolFailureDetails diagnostic={diagnostic} />}
          {diff && <DiffView diff={diff} />}
          {isWrite && writeContent && <CodePreview text={writeContent} />}
          {isRead && readBody && (
            <CodePreview
              text={readBody}
              startLine={typeof args.offset === 'number' ? args.offset : 1}
            />
          )}
          {isRead && <OpenActivityFileLink msg={msg} />}
          {(['grep', 'find', 'ls', 'search'].includes(name)) && <ActivitySearchResults msg={msg} />}
          {!diff && !isWrite && !isRead && (
            <pre className="max-h-[280px] overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-snug text-muted">
              {prettyArgs(msg.args)}
            </pre>
          )}
          {liveOutput && (
            <pre className="max-h-[280px] overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-snug text-primary/80">
              {liveOutput}
            </pre>
          )}
          {!isRead && !diff && msg.result && (
            <pre className="max-h-[280px] overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-snug text-primary/80">
              {msg.result}
            </pre>
          )}
          {msg.error && (
            <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-snug text-danger">
              {msg.error}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}
