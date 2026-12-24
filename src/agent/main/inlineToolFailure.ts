import toolFailureSource from '../../shared/toolFailure.ts?raw'

const IMPORT = /import \{[^}]*\} from ['"](?:\.\.\/)+shared\/toolFailure['"]\r?\n?/

/** The shared failure-reply helper as an installed pack runs it: its source, without exports. */
export function standaloneToolFailure(): string {
  return toolFailureSource.replace(/^export /gm, '')
}

/** The pack's source with the failure-reply helper written in place of its app-relative import
 *  (24c REQ-071): an installed pack runs from the workspace's agent folder, outside the app. */
export function inlineToolFailure(source: string): string {
  return source.replace(IMPORT, () => `${standaloneToolFailure()}\n`)
}
