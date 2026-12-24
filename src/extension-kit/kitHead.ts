// What the extension proxy puts at the start of an extension panel's <head>
// (Extensions REQ-022): base colours from the theme variables the panel's
// preload sets, the bundled Tailwind browser runtime, and the artifact frame's
// own Tailwind theme mapping. Pure: no imports, used by main and by the build.

/** The path segment under a panel's route that serves the built kit. */
export const KIT_ROUTE = '__kit'

/** The artifact frame's Tailwind block (its `@theme inline` mapping onto
 *  shadcn's variables), read out of src/artifact-frame/index.html so the kit
 *  and the frame share one copy. */
export function tailwindThemeBlock(frameHtml: string): string {
  const block = /<style type="text\/tailwindcss">([\s\S]*?)<\/style>/.exec(frameHtml)?.[1]
  if (!block || !block.includes('@theme')) throw new Error('the artifact frame has no Tailwind theme block')
  return block.trim()
}

/** Before Tailwind runs: the panel already has the theme's colours, so nothing flashes. */
export const KIT_BASE_STYLE =
  'html, body { margin: 0; height: 100%; background: var(--background, transparent); color: var(--foreground, inherit); } ' +
  'body { font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; } ' +
  '#root { min-height: 100%; }'

/** `kitUrl` ends with a slash; `theme` is the built theme.css. */
export function kitHead(kitUrl: string, theme: string): string {
  return `<style>${KIT_BASE_STYLE}</style>` +
    `<script src="${kitUrl}tailwind.js"></script>` +
    `<style type="text/tailwindcss">\n${theme}\n</style>`
}

/** Put `head` first in the page's <head>, making one when the page has none. */
export function injectKitHead(html: string, head: string): string {
  const open = /<head(\s[^>]*)?>/i.exec(html)
  if (open) return html.slice(0, open.index + open[0].length) + head + html.slice(open.index + open[0].length)
  const wrapped = `<head>${head}</head>`
  const root = /<html(\s[^>]*)?>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html)
  if (root) return html.slice(0, root.index + root[0].length) + wrapped + html.slice(root.index + root[0].length)
  return wrapped + html
}
