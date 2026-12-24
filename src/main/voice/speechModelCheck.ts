import { openAIApiBase } from '../../shared/openAIAddress'
import { PCM_SAMPLE_RATE, wavFromPcm } from '../../shared/pcmAudio'
import type { SpeechModelCheck } from '../../shared/voice'

/** How long a check waits for the server (Build Spec C-07). */
export const SPEECH_MODEL_CHECK_TIMEOUT_MS = 10_000

/** A quarter second of silence, 16 kHz mono 16-bit: the shortest recording a server takes. */
function silentWav(): Uint8Array {
  return wavFromPcm([new Uint8Array(PCM_SAMPLE_RATE / 4 * 2)])
}

/** What a server's answer to the check means. `body` is its text, read only for a 400, which
 *  counts as "no such model" when it names the model (or says a model wasn't found). */
export function speechModelCheckResult(status: number, body: string, model: string): SpeechModelCheck {
  if (status >= 200 && status < 300) {
    try {
      const value = JSON.parse(body) as { text?: unknown } | null
      if (typeof value?.text === 'string') return { result: 'ready' }
    } catch { /* not JSON: an error below */ }
    return { result: 'error', status }
  }
  if (status === 401 || status === 403) return { result: 'rejected' }
  if (status === 404) return { result: 'no-model' }
  if (status === 400) {
    const text = body.toLowerCase()
    const named = text.includes(model.toLowerCase())
      || (/\bmodel\b/.test(text) && /not found|unknown|does not exist|doesn't exist|no such|not available|not supported|invalid/.test(text))
    if (named) return { result: 'no-model' }
  }
  return { result: 'error', status }
}

/** Sends a short silent recording with `model` to `{base}/audio/transcriptions`, in the main
 *  process only: the key never reaches a window. No key: no Authorization header. */
export async function checkSpeechModel(baseUrl: string, model: string, key: string | null,
  timeoutMs = SPEECH_MODEL_CHECK_TIMEOUT_MS): Promise<SpeechModelCheck> {
  const base = openAIApiBase(baseUrl)
  if (!base) return { result: 'unreachable' }
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(silentWav())], { type: 'audio/wav' }), 'check.wav')
  form.append('model', model)
  form.append('response_format', 'json')
  try {
    const response = await fetch(new URL(`${base}/audio/transcriptions`), {
      method: 'POST', headers: key ? { Authorization: `Bearer ${key}` } : {}, body: form,
      signal: AbortSignal.timeout(timeoutMs), redirect: 'error',
    })
    return speechModelCheckResult(response.status, await response.text().catch(() => ''), model)
  } catch {
    return { result: 'unreachable' }
  }
}
