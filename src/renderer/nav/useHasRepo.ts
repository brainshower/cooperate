// Whether Changes has anything to show: the workspace folder is a git repo,
// or a plain folder holding repos. Unknown (still checking) counts as no.
import { useEffect, useState } from 'react'
import { useGitStatusSnapshot } from '../stores/gitStatusStore'
import { awaitWorkspaceSync } from '../stores/appStore'

const found = new Map<string, boolean>()

export function useHasRepo(workspaceId: string, rootPath: string): boolean {
  const git = useGitStatusSnapshot(rootPath)
  const [nested, setNested] = useState<boolean>(() => found.get(rootPath) ?? false)
  useEffect(() => {
    setNested(found.get(rootPath) ?? false)
    if (!rootPath || git.isRepo || typeof window.electronAPI?.gitFindRepos !== 'function') return
    let current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    // A workspace still waiting for trust refuses the lookup: try again a few times.
    const look = async (attempt: number) => {
      await awaitWorkspaceSync()
      if (!current) return
      window.electronAPI.gitFindRepos(rootPath, undefined, workspaceId)
        .then(repos => { found.set(rootPath, repos.length > 0); if (current) setNested(repos.length > 0) })
        .catch(() => { if (current && attempt < 5) timer = setTimeout(() => look(attempt + 1), 1000 * 2 ** attempt) })
    }
    look(0)
    return () => { current = false; if (timer) clearTimeout(timer) }
  }, [rootPath, workspaceId, git.isRepo])
  return !!rootPath && (git.isRepo || nested)
}
