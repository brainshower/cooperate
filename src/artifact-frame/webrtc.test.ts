// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WEBRTC_GLOBALS, keepNoChildFrames, removeChildFrames, removeWebRTC } from './webrtc'

afterEach(() => { document.body.replaceChildren() })

describe('WebRTC in the artifact frame', () => {
  it('T-I-001 every WebRTC name reads undefined, cannot be put back, and each read is reported as blocked', () => {
    const target = { RTCPeerConnection: class {}, RTCDataChannel: class {} } as unknown as Window & Record<string, unknown>
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    removeWebRTC(target)
    for (const name of WEBRTC_GLOBALS) expect(target[name], name).toBeUndefined()
    expect(logged).toHaveBeenCalledWith('Blocked: RTCPeerConnection (WebRTC is not available in artifacts)')
    expect(() => { (target as Record<string, unknown>).RTCPeerConnection = class {} }).toThrow()
    expect(() => Object.defineProperty(target, 'RTCPeerConnection', { value: class {} })).toThrow()
    expect(target.RTCPeerConnection).toBeUndefined()
    // A second pass (the names are already locked) does not throw.
    expect(() => removeWebRTC(target)).not.toThrow()
  })

  it('T-I-001 a child frame is removed and reported; ordinary content stays', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const text = document.createElement('p')
    const frame = document.createElement('iframe')
    document.body.append(text, frame)
    expect(removeChildFrames(window, document)).toBe(1)
    expect(frame.isConnected).toBe(false)
    expect(text.isConnected).toBe(true)
    expect(logged).toHaveBeenCalledWith('Blocked: a child frame (artifacts cannot embed frames)')
    expect(removeChildFrames(window, document)).toBe(0)
  })

  it('T-I-001 frames added later are removed before the adding script\'s timers run, in shadow trees too', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    keepNoChildFrames(window)
    const frame = document.createElement('iframe')
    document.body.appendChild(frame)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const shadowed = document.createElement('iframe')
    host.attachShadow({ mode: 'closed' }).appendChild(shadowed)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(frame.isConnected).toBe(false)
    expect(shadowed.isConnected).toBe(false)
    expect(host.isConnected).toBe(true)
  })
})
