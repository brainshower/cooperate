export type ActivityFamily = 'file' | 'skill' | 'command' | 'search' | 'terminal' | 'browser' | 'board' | 'map' | 'artifact' | 'media' | 'frames' | 'agents' | 'lock' | 'question' | 'thinking' | 'error' | 'other'
export interface ActivityDescription {
  family: ActivityFamily
  runningVerb: string
  doneVerb: string
  /** The verb's command form ("read"), for a failed step's "Couldn't read …". */
  baseVerb?: string
  subject: string
  meta?: string
  path?: string
  line?: number
  monospace?: boolean
  operation?: 'read' | 'write' | 'edit' | 'outline'
}
