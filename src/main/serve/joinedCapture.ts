import { runtimes } from '../runtime/runtimeManager'
import { SERVE_CAPTURE_FEATURE } from '../runtime/runtimeContract'
import { callServer, joinedServeFor } from './joinedServer'

export function joinedCaptureFor(workspaceId: string | undefined) {
  const joined = joinedServeFor(workspaceId)
  if (!joined || !runtimes.backEndHello(joined.runtimeId)?.features?.includes(SERVE_CAPTURE_FEATURE)) return null
  return {
    call: (method: string, args: unknown[]) => callServer(joined, 'capture', method, args)
  }
}
