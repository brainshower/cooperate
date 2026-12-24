// Tests only: a stand-in for CoOperate's main process that starts one write action with the write
// worker (writeWorker.ts) and is then killed by the test mid-write, as a crash or a force-quit
// would end it. Its one argument is JSON: the worker's script and data, and the action's options.
import { workspaceAction } from '../main/actions/workspaceAction'
import * as writeWorker from '../main/sources/writeWorker'

const { worker, workerData, options } = JSON.parse(process.argv[2]) as {
  worker: string; workerData: Record<string, unknown>; options: Parameters<typeof workspaceAction>[0] }
writeWorker.useWriteWorker(worker, { workerData })
// It never ends by itself: the worker stalls just after its first swap until the test kills it.
setInterval(() => {}, 60_000)
void workspaceAction(options).then(() => process.exit(0), () => process.exit(1))
