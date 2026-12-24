// WebRTC opens sockets that neither the frame's CSP nor its session's request
// filter sees, so an artifact's page has none (Requirements INV-01, REQ-002).
// The frame runs these two before any artifact code.

export const WEBRTC_GLOBALS = ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCSessionDescription', 'RTCIceCandidate'] as const

/** Takes the WebRTC constructors off the page for good. Reading a name reports
 *  it like any other blocked request, which is how a screenshot learns of the
 *  attempt (REQ-013.3). */
export function removeWebRTC(target: Window): void {
  for (const name of WEBRTC_GLOBALS) {
    try {
      Object.defineProperty(target, name, {
        configurable: false, enumerable: false,
        get() { console.error(`Blocked: ${name} (WebRTC is not available in artifacts)`); return undefined },
      })
    } catch { /* already locked */ }
  }
}

/** Removes every child frame under `root`, and every one the window lists. */
export function removeChildFrames(target: Window, root: ParentNode): number {
  // An object or embed counts only while it holds a page of its own.
  const found: Element[] = [...root.querySelectorAll('iframe, frame, object, embed')]
    .filter(element => /^i?frame$/i.test(element.localName) || (element as HTMLObjectElement).contentWindow)
  for (let index = target.length - 1; index >= 0; index--) {
    try { const element = target[index]?.frameElement; if (element) found.push(element) } catch { /* not ours to remove */ }
  }
  const frames = new Set(found)
  for (const element of frames) {
    element.remove()
    console.error('Blocked: a child frame (artifacts cannot embed frames)')
  }
  return frames.size
}

/** A blank child frame is a fresh page with its own WebRTC constructors, and
 *  the CSP already leaves a frame nothing to show, so the page keeps none.
 *  Removing a frame ends its page and closes anything started from it; the
 *  observer runs before any promise or timer of the script that added the
 *  frame. A page set on escaping can still hide a frame from this: the
 *  session's proxy and UDP policy (artifactFrameProtocol.ts) are what stop its
 *  sockets. */
export function keepNoChildFrames(target: Window): void {
  const watch = (root: Document | ShadowRoot) => new MutationObserver(() => removeChildFrames(target, root)).observe(root, { childList: true, subtree: true })
  watch(target.document)
  // A shadow tree is invisible to the document's observer, so each gets its own.
  const attachShadow = Element.prototype.attachShadow
  Element.prototype.attachShadow = function (init) {
    const root = attachShadow.call(this, init)
    watch(root)
    return root
  }
}
