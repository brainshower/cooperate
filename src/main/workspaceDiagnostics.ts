import { createHash } from 'node:crypto'
import { createJsonStateFile } from './jsonStateFile'
import { inspectReferences } from './workspaceReferences'
import type { Runtime } from './runtime/types'
import type { WorkspaceReport } from '../shared/workspaceDiagnostics'
import { chatWrites } from './chatWrites'
export { chatWrites }
import { isPlainObject } from './jsonUtils'

// Only an owner which passed trust and acquired workspace access records a report.
const latest = new Map<string, { scope: string; report: WorkspaceReport }>()
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const history = createJsonStateFile<Record<string, { issues: string[]; repairs: WorkspaceReport['repairs'] }>>({
  filename: 'workspace-diagnostics.json',
  defaults: {},
  normalize(value) {
    return isPlainObject(value)
      ? Object.fromEntries(
          Object.entries(value).filter(
            (pair): pair is [string, { issues: string[]; repairs: WorkspaceReport['repairs'] }] => {
              const v = pair[1]
              return (
                isPlainObject(v) &&
                Array.isArray(v.issues) &&
                Array.isArray(v.repairs) &&
                v.issues.every((id) => typeof id === 'string') &&
                v.repairs.every((k) => ['worktree', 'chat', 'artifact', 'board', 'map', 'skill', 'source'].includes(k))
              )
            },
          ),
        )
      : {}
  },
})
export async function ownerReport(root: string, recheck: boolean) {
  const { workspaceFileRuntime } = await import('./workspaceFileRuntime')
  const { isProjectTrusted } = await import('./workspaceStateStore')
  const { workspaceId } = workspaceFileRuntime(root)
  const current = latest.get(root)
  if (!isProjectTrusted(root) || current?.scope !== workspaceId) return
  if (!recheck) return current.report
  return chatWrites.run(root, async () => {
    const owner = workspaceFileRuntime(root)
    if (owner.workspaceId !== workspaceId || latest.get(root) !== current) return
    await checkWorkspace(owner.runtime, owner.path, workspaceId, root, true)
    return latest.get(root)?.report
  })
}
export async function checkWorkspace(
  runtime: Runtime,
  path: string,
  scope: string,
  locator: string,
  acknowledge: boolean,
) {
  const key = digest(locator)
  const last = history.get()[key]
  let report: WorkspaceReport | undefined
  const issues = await inspectReferences(runtime, path, scope, {
    previous: [],
    report: (value) => {
      report = value
    },
  })
  if (!report) throw new Error()
  const hashes = report.fingerprints.map(digest)
  report.notify = hashes.some((id) => !last?.issues.includes(id))
  const repairs = [...new Set([...(last?.repairs ?? []), ...report.repairs])]
  const next = { issues: acknowledge ? hashes : (last?.issues ?? []), repairs }
  if ((last || next.issues.length || repairs.length) && JSON.stringify(last) !== JSON.stringify(next)) {
    history.setSync({ ...history.get(), [key]: next })
  }
  latest.set(locator, { scope, report: { ...report, repairs } })
  return { issues, report }
}
