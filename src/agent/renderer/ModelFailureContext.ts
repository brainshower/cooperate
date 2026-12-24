import { createContext } from 'react'
/** `connected`: whether the chat's workspace can be used now (a remote one is
 *  connected); a card that resends waits for it. Absent means it can. */
/*  `workspaceId`: the chat's workspace; in one joined to a server app, a sign-in
 *  row signs the server in (Always-On Server C-12). */
export const ModelFailureContext = createContext<{ retry: (errorId: string, switchModel: boolean) => void; connected?: boolean; workspaceId?: string } | null>(null)
