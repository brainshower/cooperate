// The sidebar Search's file half: file and folder names in the workspace,
// matched as you type with the same name search the command palette uses
// (it honors the file exclusions set in Settings).
import { useEffect, useState } from 'react'
import type { FileSearchResult } from '../../shared/types'

export const FILE_RESULT_LIMIT = 20
const DEBOUNCE_MS = 150

export interface FileHit {
  path: string
  name: string
  /** The folder it's in, relative to the workspace ('' at the top). */
  folder: string
  isDirectory: boolean
}

export function fileHits(results: readonly FileSearchResult[], limit = FILE_RESULT_LIMIT): FileHit[] {
  const seen = new Set<string>()
  const hits: FileHit[] = []
  for (const result of results) {
    if (seen.has(result.path)) continue
    seen.add(result.path)
    const relative = result.relativePath ?? result.name
    const cut = relative.lastIndexOf('/')
    hits.push({ path: result.path, name: result.name, folder: cut > 0 ? relative.slice(0, cut) : '', isDirectory: !!result.isDirectory })
    if (hits.length >= limit) break
  }
  return hits
}

/** File and folder names matching `query`. A failed search shows no files and
 *  never hides the chat matches. A newer query always wins over an older one. */
export function useFileNameSearch(workspaceId: string, rootPath: string, query: string): { files: FileHit[]; searching: boolean } {
  const [state, setState] = useState<{ query: string; files: FileHit[] }>({ query: '', files: [] })
  const q = query.trim()
  useEffect(() => {
    if (!q || !rootPath) { setState({ query: q, files: [] }); return }
    let current = true
    const timer = setTimeout(() => {
      Promise.resolve().then(() => window.electronAPI.fsSearch(rootPath, q, { maxResults: FILE_RESULT_LIMIT * 2 }, workspaceId))
        .then(results => { if (current) setState({ query: q, files: fileHits(results) }) })
        .catch(() => { if (current) setState({ query: q, files: [] }) })
    }, DEBOUNCE_MS)
    return () => { current = false; clearTimeout(timer) }
  }, [q, rootPath, workspaceId])
  return { files: state.query === q ? state.files : [], searching: !!q && !!rootPath && state.query !== q }
}
