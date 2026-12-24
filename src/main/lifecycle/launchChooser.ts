// =============================================================================
// The chooser at launch (Remote Works Like Local REQ-021 AC4): a main window that
// shows it and nothing else closes without quitting. CoOperate stays running
// with no window, and the Dock icon (a second launch elsewhere) brings the
// chooser back, as a new window started with none open.
// =============================================================================

const showing = new Set<number>()
let closedAtChooser = false

/** The window shows the launch chooser (true) or opened what was chosen (false). */
export function setLaunchChooserShowing(windowId: number, isShowing: boolean): void {
  if (isShowing) showing.add(windowId)
  else showing.delete(windowId)
}

export function launchChooserShowing(windowId: number): boolean {
  return showing.has(windowId)
}

/** The last main window closed while it showed the launch chooser. */
export function noteClosedAtChooser(windowId: number): void {
  showing.delete(windowId)
  closedAtChooser = true
}

/** Every window closed: whether that was the launch chooser's (read once). */
export function takeClosedAtChooser(): boolean {
  const closed = closedAtChooser
  closedAtChooser = false
  return closed
}
