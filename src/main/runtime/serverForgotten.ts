// =============================================================================
// A server forgotten on this computer (Remote Works Like Local REQ-018 AC2): who
// keeps something of it (the workspace history, the sessions, the chooser's cached
// list) hears it here, so the Forget step needn't know them.
// =============================================================================

export interface ForgottenServer {
  recordId: string
  runtimeIds: string[]
  serverId?: string
}

const listeners = new Set<(server: ForgottenServer) => void>()

export function onServerForgotten(listener: (server: ForgottenServer) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function serverForgotten(server: ForgottenServer): void {
  for (const listener of listeners) listener(server)
}
