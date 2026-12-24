// =============================================================================
// territoryCapability — can this machine draw the terrace on the GPU?
//
// REQ-033 (Research §6.3.2, OQ-01): the terrace's CPU renderer is a verified
// fallback, but it is far heavier than the fragment shader, so when WebGL2 (with
// fragment highp) is unavailable the terrace is off by default and a user who
// explicitly turns it on gets the CPU renderer anyway. The probe runs once per
// window on a throwaway canvas (its context is released immediately); a test
// hook can force the answer so the fallback path is reachable in e2e.
// =============================================================================

let cached: boolean | null = null
let forced: boolean | null = null
const listeners = new Set<() => void>()

export function webgl2Available(): boolean {
  if (forced !== null) return forced
  if (cached !== null) return cached
  try {
    if (typeof document === 'undefined') return (cached = false)
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2')
    if (!gl) return (cached = false)
    const hp = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)
    cached = !!hp && hp.precision > 0
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return cached
  } catch {
    return (cached = false)
  }
}

/** Subscribe to a forced change (test hook); the real answer never changes within a window. */
export function subscribeWebGL2(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Test hook (e2e harness / unit tests): force the probe's answer, or `null` to restore it. */
export function __forceWebGL2Available(value: boolean | null): void {
  forced = value
  for (const l of [...listeners]) l()
}

/** Human-readable reason for a CPU fallback, for the one-time warning. */
export function cpuFallbackReason(): string {
  return webgl2Available() ? 'the WebGL2 context could not be created or its shaders failed' : 'WebGL2 with fragment highp is unavailable on this machine'
}
