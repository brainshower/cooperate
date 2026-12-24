// A React portal passes its events up the React tree, not the DOM tree. A child
// window (the PDF page window) is a portal rendered from inside a canvas panel, so
// without this its mouse events would also run the canvas's and the canvas node's
// handlers in the main window: a press there started a marquee whose mouseup never
// arrived (the page window got it), leaving the canvas "holding the mouse".
//
// This stops pointer, mouse, wheel, context-menu and drag events at the portal's
// edge. Key and focus events pass: shortcut forwarding (navigatorKeys.ts) listens
// for key presses bubbling to the child window. The Navigator is mounted at the app
// root, where nothing above it reacts to these, so it does not need this.
import React from 'react'

const stop = (event: React.SyntheticEvent) => { event.stopPropagation() }

export function PortalEventBoundary({ children }: { children: React.ReactNode }) {
  return (
    <div
      data-portal-event-boundary
      style={{ display: 'contents' }}
      onPointerDown={stop}
      onPointerUp={stop}
      onPointerMove={stop}
      onMouseDown={stop}
      onMouseUp={stop}
      onMouseMove={stop}
      onClick={stop}
      onDoubleClick={stop}
      onContextMenu={stop}
      onWheel={stop}
      onDragStart={stop}
      onDragOver={stop}
      onDrop={stop}
    >
      {children}
    </div>
  )
}
