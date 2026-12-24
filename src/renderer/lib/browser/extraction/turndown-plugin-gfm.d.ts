// turndown-plugin-gfm ships no types and has no @types package. Only the pieces
// extract.ts uses are declared.
declare module 'turndown-plugin-gfm' {
  import type TurndownService from 'turndown'

  /** Tables, strikethrough, task lists and fenced code. */
  export function gfm(service: TurndownService): void
  export function tables(service: TurndownService): void
  export function strikethrough(service: TurndownService): void
  export function taskListItems(service: TurndownService): void
}
