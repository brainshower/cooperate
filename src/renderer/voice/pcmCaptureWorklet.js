/* global AudioWorkletProcessor, registerProcessor */
// The audio thread's side of PCM capture for a speech server (recorder.ts): collects the
// microphone's samples, mixed to mono, and posts them to the window in blocks of about a
// tenth of a second. 'flush' posts what is left and answers 'flushed'. Loaded by URL as it
// is (no build step), so it is plain JavaScript.
const BLOCK = 4096
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.block = new Float32Array(BLOCK)
    this.length = 0
    this.port.onmessage = (event) => {
      if (event.data !== 'flush') return
      this.send()
      this.port.postMessage('flushed')
    }
  }
  send() {
    if (!this.length) return
    const samples = this.block.slice(0, this.length)
    this.length = 0
    this.port.postMessage(samples, [samples.buffer])
  }
  process(inputs) {
    const channels = inputs[0] || []
    const frames = channels.length ? channels[0].length : 0
    for (let i = 0; i < frames; i++) {
      let sum = 0
      for (const channel of channels) sum += channel[i]
      this.block[this.length++] = sum / channels.length
      if (this.length === BLOCK) this.send()
    }
    return true
  }
}
registerProcessor('pcm-capture', PcmCaptureProcessor)
