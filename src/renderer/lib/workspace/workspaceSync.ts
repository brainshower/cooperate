import log from '../logger'

let workspaceSyncQueue: Promise<unknown> = Promise.resolve()
export function enqueueWorkspaceSync<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
  workspaceSyncQueue = workspaceSyncQueue
    .then(fn, fn)
    .catch((err) => log.warn(`[workspace-sync] ${label} failed:`, err))
  const resultPromise = workspaceSyncQueue as Promise<T | undefined>
  return resultPromise
}

// Callers that need to invoke main-process IPC depending on a workspace's
// rootPath (e.g. terminal:create with cwd=rootPath) must await this first.
// Otherwise the IPC can race a pending workspace:create / workspace:update and
// fail validation with "outside allowed directories" because the new root
// hasn't been registered in allowedRoots yet.
export function awaitWorkspaceSync(): Promise<void> {
  return workspaceSyncQueue.then(() => undefined, () => undefined)
}
