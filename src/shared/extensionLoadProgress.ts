/** One file of an extension's page. `waiting`: another file asks for it, and it is not on its way yet. */
export interface ExtensionLoadFile { name: string; bytes: number; state: 'waiting' | 'loading' | 'done' | 'failed' }

/** What a page of a joined server's extension has received while it loads (Remote Window Loading).
 *  Two panels of one extension in a workspace load the same files, so they share it. */
export interface ExtensionLoadProgress {
  /** In the order they were first heard of. */
  files: ExtensionLoadFile[]
  done: number
  failed: number
  /** The files known so far: each file that arrives may name more. */
  total: number
  bytes: number
  bytesPerSecond: number
  /** How long nothing has arrived. */
  quietMs: number
  /** The page has asked the server for its data. */
  reading: boolean
  /** Its calls still waiting for an answer. */
  callsOpen: number
  /** Its calls the server gave no answer to. */
  callsFailed: number
}
