// =============================================================================
// agentDrop — pure helper to format dropped file paths as chat @-mentions.
// A search-line drag carries a line number, mentioned as @path:line.
// Unit-testable.
// =============================================================================

export interface LineRef {
  path?: string
  line?: number
}

export function buildFileMentions(paths: string[], lineRef: LineRef | null): string {
  return paths
    .map((p) => (lineRef?.path === p && lineRef.line ? `@${p}:${lineRef.line}` : `@${p}`))
    .join(' ')
}

/** Make the original paths visible to the agent and in the conversation. */
export function withExternalFiles(text: string, files: string[]): string {
  return files.length ? [text, `Attached local files (use workspace_read or workspace_outline):\n${files.map(file => `- ${JSON.stringify(file)}`).join('\n')}`].filter(Boolean).join('\n\n') : text
}
