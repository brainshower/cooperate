import type { Runtime } from '../../main/runtime/types'
import { hostCodingDir, hostJoin } from './codingDir'
import { hostFileExists } from './extensionInstall'

/** Pi auto-loads managed extension directories, including copies from old Cate versions. */
export async function removeSubagentExtension(runtime: Runtime, cwd: string): Promise<void> {
  for (const name of ['cate-subagent', 'subagent']) {
    const directory = hostJoin(runtime.id, hostCodingDir(runtime.id, cwd), 'extensions', name)
    if (await hostFileExists(runtime, directory)) await runtime.file.remove(directory)
  }
}
