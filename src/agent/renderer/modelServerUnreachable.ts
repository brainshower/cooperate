import type { AppTFunction } from '../../shared/i18n'
import type { CateAgentModelRef } from '../../shared/types'
import { modelCompanyName } from '../../shared/modelPaymentLabel'
import { isLoopbackAddress, type FailurePlace } from '../../shared/modelServerPlace'
import { networkBlockSuffix } from '../../renderer/lib/workspace/networkBlockText'

/** The plain sentence for a model server that couldn't be reached (C-8): from a
 *  remote workspace, the server and the address (or the provider) it couldn't
 *  reach, plus (in the card, `withLoopback`) the loopback sentence; from a local one, today's
 *  "Can't reach <company>". The chat card and the panel header share it. */
export function unreachableSentence(t: AppTFunction, model: CateAgentModelRef, place: FailurePlace | undefined, withLoopback: boolean): string {
  const company = modelCompanyName(model)
  if (!place) return t('agent:modelFailure.unreachable', { company })
  const sentence = t('agent:modelFailure.unreachableFromServer', { server: place.server, address: place.address ?? company })
  if (!withLoopback) return sentence
  if (place.address && isLoopbackAddress(place.address)) return `${sentence} ${t('agent:modelFailure.loopbackOnServer')}`
  return sentence
}

/** The card's one more line when the server's own request was clearly blocked by its
 *  operating system (REQ-007 AC5, provisional; Build Spec §F.3 item 2): it names the
 *  setting there, worded for the server's platform. Nothing on this screen can open
 *  it, so it has no button. None for any other failure, or from an older server. */
export function serverNetworkBlockLine(t: AppTFunction, place: FailurePlace | undefined): string | undefined {
  const suffix = networkBlockSuffix(place?.networkBlock)
  return place && suffix ? t(`agent:modelFailure.localNetworkBlockedOnServer${suffix}`, { server: place.server }) : undefined
}
