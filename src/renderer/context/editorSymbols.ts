// =============================================================================
// editorSymbols — the enclosing-symbol chain for a Monaco model position
// (REQ-012 AC6, [ASSUMPTION-04]).
//
// Asks Monaco's own document-symbol registry for the model's provider (the
// bundled TS/JS, JSON, CSS and HTML modes each register one), so no language
// is special-cased here. A language with no provider, a provider that fails,
// or one that does not answer within the enrichment bound simply yields no
// structural path — REQ-012 already permits that degradation.
// =============================================================================

import * as monaco from 'monaco-editor'
import { StandaloneServices } from 'monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js'
import { ILanguageFeaturesService } from 'monaco-editor/esm/vs/editor/common/services/languageFeatures.js'
import { symbolChainAt, type SymbolLike } from './symbolChain'

export { symbolChainAt } from './symbolChain'

interface DocumentSymbolProviderRegistry {
  documentSymbolProvider: {
    ordered(model: monaco.editor.ITextModel): monaco.languages.DocumentSymbolProvider[]
  }
}

/** How many document-symbol providers Monaco has for the model (diagnostics). */
export function symbolProviderCount(model: monaco.editor.ITextModel): number {
  const service = StandaloneServices.get<DocumentSymbolProviderRegistry>(ILanguageFeaturesService)
  return service.documentSymbolProvider.ordered(model).length
}

export async function enclosingSymbols(model: monaco.editor.ITextModel, line: number, column: number): Promise<string[]> {
  const service = StandaloneServices.get<DocumentSymbolProviderRegistry>(ILanguageFeaturesService)
  const providers = service.documentSymbolProvider.ordered(model)
  const token = new monaco.CancellationTokenSource().token
  for (const provider of providers) {
    const symbols = await provider.provideDocumentSymbols(model, token)
    if (!symbols) continue
    return symbolChainAt(symbols as SymbolLike[], line, column)
  }
  return []
}
