import { registerBunOAuthFlows } from '@earendil-works/pi-ai/bun-oauth'

let registered = false

export function registerOAuthFlows(): void {
  if (registered) return
  // Pi's default relative dynamic OAuth import cannot resolve inside the Electron bundle.
  registerBunOAuthFlows()
  registered = true
}
