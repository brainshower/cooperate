/// <reference types="vite/client" />

declare module 'monaco-editor/esm/vs/base/common/worker/simpleWorker.js' {
  export class SimpleWorkerServer {
    constructor(
      postMessage: (message: unknown, transfer?: Transferable[]) => void,
      requestHandlerFactory: ((workerServer: unknown) => unknown) | null,
    )
    onmessage(message: unknown): void
  }
}

declare module 'monaco-editor/esm/vs/editor/common/services/editorSimpleWorker.js' {
  export class EditorSimpleWorker {
    constructor(host: unknown, foreignModuleFactory: ((ctx: unknown, createData: unknown) => unknown) | null)
  }
}

declare module 'monaco-editor/esm/vs/editor/common/services/editorWorkerHost.js' {
  export const EditorWorkerHost: {
    getChannel(workerServer: unknown): unknown
  }
}

// Context Service (REQ-012 AC6): the standalone service registry and the
// language-features service, so the editor's context reader can ask whichever
// document-symbol provider Monaco registered for a model (TS/JS, JSON, CSS,
// HTML workers) without a per-language switch.
declare module 'monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js' {
  export const StandaloneServices: {
    get<T>(id: unknown): T
  }
}

declare module 'monaco-editor/esm/vs/editor/common/services/languageFeatures.js' {
  export const ILanguageFeaturesService: unknown
}
