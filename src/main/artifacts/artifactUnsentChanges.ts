// =============================================================================
// Unsent artifact changes at quit (Requirements REQ-030.4). Each window tells
// main which of its viewers hold changes the user has not sent. Quitting asks
// once, in one window, for all of them (Send, Discard or Cancel) before
// anything is torn down; a Cancel keeps the app running. No electron here:
// artifactService.ts wires the windows in, shutdown.ts asks.
// =============================================================================

const unsentByWindow = new Map<number, string[]>()

/** A window's viewers with unsent changes, by label. An empty list clears it. */
export function noteUnsentChanges(windowId: number, labels: unknown): void {
  const list = Array.isArray(labels) ? labels.filter((label): label is string => typeof label === 'string') : []
  if (list.length) unsentByWindow.set(windowId, list)
  else unsentByWindow.delete(windowId)
}

export function windowsWithUnsentChanges(): number[] { return [...unsentByWindow.keys()] }

/** The one open question: a quit's, or a detached window's close. `answered`
 *  settles with the answer, or 'gone' when the window's page went away first. */
type Waiting = { windowId: number; done(proceed: boolean): void; gone(): void; answered: Promise<boolean | 'gone'> }
let waiting: Waiting | null = null

/** Opens the one question for a window. `onAnswer` runs for Send or Discard (true) and Cancel (false). */
function wait(windowId: number, onAnswer?: (proceed: boolean) => void): Waiting {
  let settle!: (value: boolean | 'gone') => void
  const answered = new Promise<boolean | 'gone'>(resolve => { settle = resolve })
  const mine: Waiting = {
    windowId, answered,
    done: proceed => { if (waiting === mine) waiting = null; onAnswer?.(proceed); settle(proceed) },
    gone: () => { if (waiting === mine) waiting = null; settle('gone') },
  }
  waiting = mine
  return mine
}

/** The window answered: true to go on quitting, false when the user cancelled. */
export function noteUnsentQuitAnswer(windowId: number, proceed: boolean): void {
  if (waiting?.windowId === windowId) waiting.done(proceed)
}

/** A window that goes away takes its viewers with it, and cannot hold a quit. */
export function noteUnsentWindowClosed(windowId: number): void {
  unsentByWindow.delete(windowId)
  if (waiting?.windowId === windowId) waiting.gone()
}

/** A window's page started again (its renderer crashed and was reloaded, or
 *  it was reloaded): the fresh page holds no unsent changes and shows no
 *  dialog, so a question asked of the old page will never be answered. */
export function noteUnsentWindowReloaded(windowId: number): void {
  noteUnsentWindowClosed(windowId)
}

export interface UnsentQuitWindows {
  isAlive(windowId: number): boolean
  /** Ask the window to show its dialog. `others`: the labels of every other
   *  window's artifacts with unsent changes, which the same dialog names too. */
  ask(windowId: number, others: string[]): void
  /** Have a window send or discard all its unsent changes, without asking;
   *  resolves why a send failed, or null. */
  settle(windowId: number, action: 'send' | 'discard'): Promise<string | null>
}

let windows: UnsentQuitWindows | null = null
export function setUnsentQuitWindows(value: UnsentQuitWindows | null): void { windows = value }

/** The window the quit question shows in: the focused one when it holds changes, else the first that does. */
function asker(preferred?: number): number | undefined {
  const holding = windowsWithUnsentChanges()
  return preferred !== undefined && holding.includes(preferred) ? preferred : holding[0]
}

let settling: Promise<boolean> | null = null

/** Resolves true when the quit may go on: the unsent changes of every window
 *  were sent or discarded (or their windows are gone); false on Cancel. One
 *  dialog asks for all of them (REQ-030.4), in one window; its Send and
 *  Discard reach the other windows through `settleOtherWindows`. A quit while
 *  the question is open waits for the same answer instead of asking again. */
export function settleUnsentChangesBeforeQuit(preferredWindow?: number): Promise<boolean> {
  settling ??= (async () => {
    try {
      for (;;) {
        for (const windowId of windowsWithUnsentChanges()) if (!windows?.isAlive(windowId)) unsentByWindow.delete(windowId)
        // A detached window's close question is already open. Its answer comes
        // first: Cancel there stops the quit too; after Send or Discard the quit
        // asks only about what is left. Never two dialogs, never a lost answer.
        if (waiting) {
          if (await waiting.answered === false) return false
          continue
        }
        const windowId = asker(preferredWindow)
        if (windowId === undefined || !windows) return true
        const others = windowsWithUnsentChanges().filter(id => id !== windowId).flatMap(id => unsentByWindow.get(id) ?? [])
        const question = wait(windowId)
        windows.ask(windowId, others)
        const answer = await question.answered
        // The asked window closed, or its page started again: ask again wherever changes are left.
        if (answer === 'gone') continue
        if (!answer) return false
        // Sent or discarded, here and in the other windows: nothing is left to ask about.
        unsentByWindow.clear()
        return true
      }
    } finally { settling = null }
  })()
  return settling
}

/** The asking window's Send or Discard, carried to every other window that
 *  holds unsent changes. Resolves the first reason a send failed, or null. */
export async function settleOtherWindows(askingWindow: number, action: 'send' | 'discard'): Promise<string | null> {
  let failed: string | null = null
  for (const windowId of windowsWithUnsentChanges().filter(id => id !== askingWindow)) {
    if (!windows?.isAlive(windowId)) { unsentByWindow.delete(windowId); continue }
    const reason = await windows.settle(windowId, action).catch(error => error instanceof Error ? error.message : String(error))
    if (reason) failed ??= reason
    else unsentByWindow.delete(windowId)
  }
  return failed
}

/** A window closed by its own close button (a detached window): when it holds
 *  unsent changes the close waits for the same question, and `close` is called
 *  once they were sent or discarded. True when the close must wait. */
export function holdCloseForUnsentChanges(windowId: number, close: () => void): boolean {
  if (!unsentByWindow.has(windowId) || !windows?.isAlive(windowId)) return false
  // One question at a time: while one is open the window stays as it is.
  if (waiting) return true
  wait(windowId, proceed => {
    if (!proceed) return
    unsentByWindow.delete(windowId)
    close()
  })
  windows.ask(windowId, [])
  return true
}

/** Tests start clean. */
export function resetUnsentChanges(): void { unsentByWindow.clear(); waiting = null; windows = null; settling = null }
