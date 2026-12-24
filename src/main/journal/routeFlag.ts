import type { ContextEnvelope } from '../../shared/contextCapture'
import type { OptimizationCaptureStatus } from '../../shared/optimizationCapture'
import { flagLocation, parseFlagReference, withFlagReference, type FlagLocation, type FlagReference } from './flagReference'

type FlagOutcome = 'written' | 'unavailable' | 'failed'

interface FlagRoute {
  localEnabled: boolean
  localStatus: OptimizationCaptureStatus
  serverId?: string
  joined?: { call(method: string, args: unknown[]): Promise<unknown> } | null
  localReference(location: FlagLocation): Promise<FlagReference>
  write(reference: FlagReference & { server?: string }): Promise<FlagOutcome>
}

export async function routeFlag(note: string, envelope: ContextEnvelope, route: FlagRoute): Promise<FlagOutcome> {
  const { joined, serverId } = route
  if (!route.localEnabled) {
    if (!joined) return 'unavailable'
    try {
      // Only the server's own answer can say its folder is unavailable; a call that
      // never got an answer is a failed save (REQ-037 AC6, REQ-038 AC3).
      const response = await joined.call('flag', [note, envelope])
      if (!response || typeof response !== 'object' || !('outcome' in response)) return 'failed'
      return response.outcome === 'written' || response.outcome === 'unavailable' ? response.outcome : 'failed'
    } catch { return 'failed' }
  }
  if (route.localStatus !== 'recording') return 'unavailable'
  const location = flagLocation(envelope)
  const context = joined
    ? await withFlagReference(async () => parseFlagReference(await joined.call('get', [{ flagLocation: location }])))
    : serverId ? {} : await route.localReference(location)
  return route.write({ ...context, server: serverId })
}
