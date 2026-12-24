/** Release briefs (a board, map, artifact or extension item handed back to its agent) start with
 *  this line, so the chat can leave them out, live and after it is reopened
 *  from its saved history (Artifacts REQ-029.8). The agent still reads the
 *  whole brief. A structured prefix, never inferred from the brief's prose. */
export type ReleaseBriefKind = 'artifact' | 'board' | 'map' | 'item'
export const releaseBriefMarker = (kind: ReleaseBriefKind, id: string) => `<cate-release-brief kind="${kind}" id="${id.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')}"/>`
export const withReleaseBriefMarker = (kind: ReleaseBriefKind, id: string, brief: string) => `${releaseBriefMarker(kind, id)}\n${brief}`
export const isReleaseBrief = (text: string): boolean => /^<cate-release-brief kind="(?:artifact|board|map|item)" id="[^"<>]+"\/>\r?\n/.test(text)
