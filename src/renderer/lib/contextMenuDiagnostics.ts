// Test-only native-menu diagnostics, gated on the installed CATE_E2E harness.
type MenuItem = { label?: string; submenu?: MenuItem[] }

let latestLabels: string[] = []

/** Records the actual template handed to Electron so E2E can inspect native
 * menus that Playwright cannot query after they leave the renderer process. */
export function recordContextMenu(items: MenuItem[]): void {
  if (!window.__cateE2E) return
  latestLabels = items.flatMap((item) => [item.label, ...(item.submenu ? flatten(item.submenu) : [])])
    .filter((label): label is string => !!label)
}

function flatten(items: MenuItem[]): string[] {
  return items.flatMap((item) => [item.label, ...(item.submenu ? flatten(item.submenu) : [])])
    .filter((label): label is string => !!label)
}

export function lastContextMenuLabels(): string[] { return [...latestLabels] }
