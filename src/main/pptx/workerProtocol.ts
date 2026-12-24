// PPTX Presentations REQ-002: the messages between main and the deck worker.
import type { PptxErrorCode } from './pptxErrors'
import type { DeckOutline } from './worker/deckOutline'
import type { DeckHtml, RunResult } from './worker/deckOps'

export type WorkerRequest =
  | { op: 'outline'; deckBytes: Uint8Array; deckPath: string; cursor?: string }
  | { op: 'run'; deckBytes: Uint8Array | null; fromBytes: Uint8Array | null; keepSlides: boolean; strict?: boolean; script: string; timeoutMs?: number }
  | { op: 'html'; deckBytes: Uint8Array }

export type WorkerResultFor<R extends WorkerRequest> =
  R extends { op: 'outline' } ? DeckOutline : R extends { op: 'run' } ? RunResult : DeckHtml

export type WorkerReply =
  | { ok: true; result: DeckOutline | RunResult | DeckHtml }
  | { ok: false; code: PptxErrorCode; message: string }

export type WorkerToMain =
  | { type: 'reply'; reply: WorkerReply }
  | { type: 'readImage'; id: number; path: string }

export type MainToWorker =
  | { type: 'image'; id: number; bytes?: Uint8Array; error?: string; code?: PptxErrorCode }
