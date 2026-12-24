// The output cap alone, for the per-turn summary's one-shot (REQ-032): that
// request loads no other extension, and is capped like any voice reply.
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { capOutputTokens, voiceOutputLimit } from './index'

export default function (pi: ExtensionAPI) {
  pi.on('before_provider_request', (event) => capOutputTokens(event.payload, voiceOutputLimit()))
}
