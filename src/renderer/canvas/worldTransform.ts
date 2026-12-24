// =============================================================================
// worldTransform — the imperative world-div transform and the module-level
// canvas stylesheet, shared by every Canvas instance.
//
// Split out of Canvas.tsx so the gesture-time timer logic is unit testable
// without mounting the whole canvas (Canvas.zoomLayers.test).
//
// REQ-020 (per-node compositor layers during a zoom, UF-3) was withdrawn by the
// owner on 2026-09-29 (GAP-015): measured in one session it added 0.7-1.6
// points of graphics-CPU peak on zoom and no renderer-CPU or frame-time gain.
// =============================================================================

// Module-level style injection — shared across all Canvas instances
let canvasStyleInjected = false
export function injectCanvasInteractingStyle(): void {
  if (canvasStyleInjected) return
  canvasStyleInjected = true
  const style = document.createElement('style')
  style.textContent = `
    /* Temporary zoom target: neutral dashed outline, distinct from selection's
       blue outer ring. No focus, stacking or input-routing changes on hover. */
    [data-zoom-hover-target] {
      outline: 2px dashed var(--text-muted);
      outline-offset: 2px;
    }
    .canvas-interacting iframe,
    .canvas-interacting webview,
    .canvas-interacting .monaco-editor,
    .canvas-interacting .xterm,
    .canvas-interacting .xterm-screen,
    .canvas-interacting .xterm-helper-textarea {
      pointer-events: none !important;
    }
    /* REQ-023: enumerated, not ".xterm *" — a descendant-universal rule made
       every canvas-interacting toggle a document-wide style recalculation. */
    .canvas-interacting .xterm,
    .canvas-interacting .xterm-screen,
    .canvas-interacting .xterm-helper-textarea {
      cursor: grabbing !important;
    }
    /* Hand tool active (idle): let left-presses on interactive panel content
       fall through to the canvas pan handler instead of being swallowed. */
    .canvas-tool-hand iframe,
    .canvas-tool-hand webview,
    .canvas-tool-hand .monaco-editor,
    .canvas-tool-hand .xterm,
    .canvas-tool-hand .xterm-screen,
    .canvas-tool-hand .xterm-helper-textarea {
      pointer-events: none !important;
      cursor: grab !important;
    }
    /* Hand tool active: the whole node is inert. Only the grab cursor shows
       (no resize/"scale", text, or button cursors), and every left-press falls
       through to the node container -> canvas pan handler. Panel content, chrome
       buttons, and resize strips stop intercepting events, so nothing is
       clickable in this mode.
       REQ-023: the elements are enumerated instead of "[data-node-id] *". A
       descendant-universal rule puts the whole node subtree in the invalidation
       set of every class in the compound, so toggling canvas-interacting (the
       rule below) recalculated ~1,000 elements at every gesture boundary
       (T-M-002 / T-M-012). Panel content is pointer-events: none here, so only
       the chrome elements that set their own cursor need the override — and
       the dim overlay every UNFOCUSED node carries, which sets an inline
       cursor (GAP-001: without it eight of nine nodes showed the arrow). */
    .canvas-tool-hand [data-node-id],
    .canvas-tool-hand [data-node-id] button,
    .canvas-tool-hand [data-node-id] a,
    .canvas-tool-hand [data-node-id] input,
    .canvas-tool-hand [data-node-id] textarea,
    .canvas-tool-hand [data-node-id] select,
    .canvas-tool-hand [data-node-id] [role="button"],
    .canvas-tool-hand [data-node-id] [data-dock-panel-id],
    .canvas-tool-hand [data-node-id] [data-grab-button],
    .canvas-tool-hand [data-node-id] [data-unfocused-overlay],
    .canvas-tool-hand [data-node-id] .xterm,
    .canvas-tool-hand [data-node-id] .xterm-screen,
    .canvas-tool-hand [data-node-id] .monaco-editor,
    .canvas-tool-hand [data-resize-frame-for],
    .canvas-tool-hand [data-resize-frame-for] [data-resize-overlay] {
      cursor: grab !important;
    }
    .canvas-tool-hand [data-node-id] [data-panel-content],
    .canvas-tool-hand [data-grab-button],
    .canvas-tool-hand [data-resize-overlay] {
      pointer-events: none !important;
    }
    /* Focused editors need wheel hit-testing when the Hand tool is idle.
       The canvas still owns presses and clicks in capture. */
    .canvas-tool-hand:not(.canvas-interacting) [data-node-active="true"] [data-editor-wheel-surface],
    .canvas-tool-hand:not(.canvas-interacting) [data-node-active="true"] [data-editor-wheel-surface] .monaco-editor {
      pointer-events: auto !important;
    }
    /* That hit-testable surface still shows the Hand tool's grab, not Monaco's
       or the preview's text cursor. Keyed on canvas-tool-hand and the focused
       node only (never canvas-interacting), so a gesture boundary does not
       recalculate the editor's subtree; during a pan the surface is
       pointer-events: none again and the node shows grabbing. Enumerated, like
       the rule above: the surface, then each element that sets its own cursor. */
    .canvas-tool-hand [data-node-active="true"] [data-editor-wheel-surface],
    .canvas-tool-hand [data-node-active="true"] [data-editor-wheel-surface] a,
    .canvas-tool-hand [data-node-active="true"] [data-editor-wheel-surface] button,
    .canvas-tool-hand [data-node-active="true"] [data-editor-wheel-surface] .view-lines,
    .canvas-tool-hand [data-node-active="true"] [data-editor-wheel-surface] .line-numbers,
    .canvas-tool-hand [data-node-active="true"] [data-editor-wheel-surface] .codicon,
    .canvas-tool-hand [data-node-active="true"] [data-editor-wheel-surface] .minimap,
    .canvas-tool-hand [data-node-active="true"] [data-editor-wheel-surface] .scrollbar,
    .canvas-tool-hand [data-node-active="true"] [data-editor-wheel-surface] .slider {
      cursor: grab !important;
    }
    /* During an active hand-pan, show the closed-hand (grabbing) cursor over
       nodes too, matching the canvas background. */
    .canvas-interacting.canvas-tool-hand [data-node-id],
    .canvas-interacting.canvas-tool-hand [data-node-id] button,
    .canvas-interacting.canvas-tool-hand [data-node-id] a,
    .canvas-interacting.canvas-tool-hand [data-node-id] input,
    .canvas-interacting.canvas-tool-hand [data-node-id] textarea,
    .canvas-interacting.canvas-tool-hand [data-node-id] select,
    .canvas-interacting.canvas-tool-hand [data-node-id] [role="button"],
    .canvas-interacting.canvas-tool-hand [data-node-id] [data-dock-panel-id],
    .canvas-interacting.canvas-tool-hand [data-node-id] [data-grab-button],
    .canvas-interacting.canvas-tool-hand [data-node-id] [data-unfocused-overlay],
    .canvas-interacting.canvas-tool-hand [data-node-id] .xterm,
    .canvas-interacting.canvas-tool-hand [data-node-id] .xterm-screen,
    .canvas-interacting.canvas-tool-hand [data-node-id] .monaco-editor,
    .canvas-interacting.canvas-tool-hand [data-resize-frame-for],
    .canvas-interacting.canvas-tool-hand [data-resize-frame-for] [data-resize-overlay] {
      cursor: grabbing !important;
    }
  `
  document.head.appendChild(style)
}
export function __resetCanvasStyleInjectionForTest(): void { canvasStyleInjected = false }

/** How long after the last pan/zoom change the world layer stays promoted (INV-04: toggled, never permanent). */
export const WORLD_SETTLE_MS = 150

export interface WorldTransformDriver {
  /** Write the transform. */
  apply(zoom: number, offset: { x: number; y: number }): void
  /** Clear the settle timer (unmount). */
  dispose(): void
}

// A canvas can itself sit inside a zoomed panel. Keep this out of inherited
// styles so a wheel gesture does not invalidate the whole world subtree.
const worldZoom = new WeakMap<Element, number>()
export const WORLD_ZOOM_CHANGED = 'cooperate:world-zoom'
export function scaleOfWorld(world: Element): number { return worldZoom.get(world) ?? 1 }

export function createWorldTransformDriver(getWorld: () => HTMLElement | null): WorldTransformDriver {
  let settleTimer: ReturnType<typeof setTimeout> | null = null
  const settle = () => {
    const el = getWorld()
    if (el) el.style.willChange = 'auto'
    settleTimer = null
  }
  return {
    apply(zoom, offset) {
      const el = getWorld()
      if (!el) return
      el.style.transform = `scale(${zoom}) translate(${offset.x / zoom}px, ${offset.y / zoom}px)`
      if (scaleOfWorld(el) !== zoom) {
        worldZoom.set(el, zoom)
        el.dispatchEvent(new Event(WORLD_ZOOM_CHANGED))
      }
      // REQ-024 (part 2): `--zoom` is published on the glow layers that read it,
      // never on the world element. An inherited custom property written on the
      // world recalculated the whole world subtree on every zoom frame — T-M-012
      // measured 59 × ~787-element "Recalculate Style" events, 240 ms of a 1.9 s
      // wheel zoom (13%), falling to 30 ms / ≤ 42 elements without the write.
      // A glow layer is a leaf, so its own property change costs one element.
      // Own glows only (GAP-003): glow layers are direct children of their
      // world, and a canvas-type panel nests a whole world inside a node, so a
      // descendant query would write THIS canvas's zoom onto the inner
      // canvas's glows.
      const z = String(zoom)
      for (const child of el.children) {
        if (child.hasAttribute('data-glow-for') || child.hasAttribute('data-relation-layer')) (child as HTMLElement).style.setProperty('--zoom', z)
      }

      // Promote the world to its own GPU layer for the duration of the gesture so
      // pan/zoom stays smooth, then de-promote once it settles. While promoted,
      // Chromium bitmap-scales the layer's cached texture (blurs thin SVG icon
      // strokes); removing will-change forces a crisp re-raster at the resting
      // transform. Debounced so it only fires after the user stops interacting.
      el.style.willChange = 'transform'
      if (settleTimer) clearTimeout(settleTimer)
      settleTimer = setTimeout(settle, WORLD_SETTLE_MS)
    },
    dispose() {
      if (settleTimer) clearTimeout(settleTimer)
      settleTimer = null
    },
  }
}
