/** Pi 0.85's chars/4 fallback while post-compaction provider usage is unknown.
 * Keep this small adapter in main instead of bundling Pi's CLI/runtime. The
 * parity harness checks it against Pi's exported estimateTokens implementation. */
export function estimateContextMessage(value: unknown): number {
  const message = value as { role?: string; content?: string | Array<{ type: string; text?: string; thinking?: string; name?: string; arguments?: unknown }>; command?: string; output?: string; summary?: string }
  if (message.role === 'branchSummary' || message.role === 'compactionSummary') return Math.ceil((message.summary?.length ?? 0) / 4)
  if (message.role === 'bashExecution') return Math.ceil(((message.command?.length ?? 0) + (message.output?.length ?? 0)) / 4)
  if (typeof message.content === 'string') return Math.ceil(message.content.length / 4)
  const chars = (message.content ?? []).reduce((sum, block) => sum + (block.type === 'text' ? block.text?.length ?? 0
    : block.type === 'image' ? 4800 : message.role === 'assistant' && block.type === 'thinking' ? block.thinking?.length ?? 0
      : message.role === 'assistant' && block.type === 'toolCall' ? (block.name?.length ?? 0) + JSON.stringify(block.arguments ?? {}).length : 0), 0)
  return Math.ceil(chars / 4)
}
