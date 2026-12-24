// @vitest-environment jsdom
// REQ-017 (UF-4): WebGL contexts are released and GL objects are not leaked.
// Test Plan: ui-performance §4.5.2
import { expect, vi, test } from 'vitest'
import { createTerritoryGL } from './territoryGL'

function glHarness(opts: { precision?: number; compileOk?: boolean; programOk?: boolean; linkOk?: boolean } = {}) {
  const { precision = 23, compileOk = true, programOk = true, linkOk = true } = opts
  const loseContext = vi.fn()
  let shaderId = 0
  const gl = {
    FRAGMENT_SHADER: 1, VERTEX_SHADER: 2, HIGH_FLOAT: 3, COMPILE_STATUS: 4, LINK_STATUS: 5, ARRAY_BUFFER: 6, STATIC_DRAW: 7, FLOAT: 8,
    TEXTURE0: 9, TEXTURE1: 10, TEXTURE_2D: 11, TEXTURE_MIN_FILTER: 12, TEXTURE_MAG_FILTER: 13, TEXTURE_WRAP_S: 14, TEXTURE_WRAP_T: 15,
    NEAREST: 16, LINEAR: 17, CLAMP_TO_EDGE: 18, RGBA32F: 19, R8: 20, RED: 21, UNSIGNED_BYTE: 22, UNPACK_ALIGNMENT: 23, DEPTH_TEST: 24,
    BLEND: 25, FUNC_ADD: 26, ONE: 27, ONE_MINUS_SRC_ALPHA: 28, COLOR_BUFFER_BIT: 29, SCISSOR_TEST: 30, TRIANGLES: 31, RGBA: 32,
    getShaderPrecisionFormat: vi.fn(() => ({ precision })),
    createShader: vi.fn(() => ({ id: ++shaderId })), shaderSource: vi.fn(), compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => compileOk), getShaderInfoLog: vi.fn(() => 'log'), deleteShader: vi.fn(),
    createProgram: vi.fn(() => (programOk ? { program: true } : null)), attachShader: vi.fn(), bindAttribLocation: vi.fn(), linkProgram: vi.fn(),
    getProgramParameter: vi.fn(() => linkOk), getProgramInfoLog: vi.fn(() => 'log'), deleteProgram: vi.fn(),
    createVertexArray: vi.fn(() => ({})), bindVertexArray: vi.fn(), deleteVertexArray: vi.fn(),
    createBuffer: vi.fn(() => ({})), bindBuffer: vi.fn(), bufferData: vi.fn(), deleteBuffer: vi.fn(),
    enableVertexAttribArray: vi.fn(), vertexAttribPointer: vi.fn(), getUniformLocation: vi.fn(() => ({})),
    createTexture: vi.fn(() => ({})), activeTexture: vi.fn(), bindTexture: vi.fn(), texParameteri: vi.fn(), texStorage2D: vi.fn(), texImage2D: vi.fn(), deleteTexture: vi.fn(),
    useProgram: vi.fn(), uniform1i: vi.fn(), uniform1f: vi.fn(), uniform2f: vi.fn(), pixelStorei: vi.fn(), disable: vi.fn(), enable: vi.fn(),
    blendEquation: vi.fn(), blendFunc: vi.fn(), clearColor: vi.fn(), viewport: vi.fn(),
    getExtension: vi.fn((name: string) => (name === 'WEBGL_lose_context' ? { loseContext } : null)),
  }
  const canvas = document.createElement('canvas')
  vi.spyOn(canvas, 'getContext').mockReturnValue(gl as unknown as WebGL2RenderingContext)
  return { gl, canvas, loseContext }
}

test('T-U-046 every failure path loses the context and deletes any compiled shader before returning null', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {})
  // no fragment highp
  const a = glHarness({ precision: 0 })
  expect(createTerritoryGL(a.canvas)).toBeNull(); expect(a.loseContext).toHaveBeenCalledTimes(1)
  // shader compile failure: compile() deletes the failing shader itself; the surviving one must be deleted too
  const b = glHarness({ compileOk: false })
  expect(createTerritoryGL(b.canvas)).toBeNull(); expect(b.loseContext).toHaveBeenCalledTimes(1)
  expect(b.gl.deleteShader).toHaveBeenCalledTimes(b.gl.createShader.mock.calls.length)
  // createProgram returns null — must not be non-null-asserted (c4)
  const c = glHarness({ programOk: false })
  expect(createTerritoryGL(c.canvas)).toBeNull(); expect(c.loseContext).toHaveBeenCalledTimes(1)
  expect(c.gl.deleteShader).toHaveBeenCalledTimes(2)
  // link failure
  const d = glHarness({ linkOk: false })
  expect(createTerritoryGL(d.canvas)).toBeNull(); expect(d.loseContext).toHaveBeenCalledTimes(1)
  expect(d.gl.deleteProgram).toHaveBeenCalledTimes(1)
  vi.restoreAllMocks()
})

test('T-U-047 dispose() deletes buffer, VAO and program, then loses the context exactly once', () => {
  const { gl, canvas, loseContext } = glHarness()
  const renderer = createTerritoryGL(canvas)
  expect(renderer).not.toBeNull()
  renderer!.dispose(); renderer!.dispose()
  expect(gl.deleteTexture).toHaveBeenCalledTimes(2)
  expect(gl.deleteBuffer).toHaveBeenCalledTimes(1)
  expect(gl.deleteVertexArray).toHaveBeenCalledTimes(1)
  expect(gl.deleteProgram).toHaveBeenCalledTimes(1)
  expect(loseContext).toHaveBeenCalledTimes(1)
})
