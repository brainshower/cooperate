/** CDP positions and V8 coverage offsets both count UTF-16 code units. */
export function sourceOffset(source, lineNumber, columnNumber) {
  const lines = source.split('\n')
  return lines.slice(0, lineNumber).reduce((sum, line) => sum + line.length + 1, 0) + columnNumber
}

/** Select the smallest enclosing function, not its enclosing bundle wrapper. */
function preciseFunction(coverage, target) {
  const functions = coverage?.result.find(script => script.scriptId === target.scriptId)?.functions ?? []
  const matches = functions.filter(fn => fn.ranges[0].startOffset <= target.offset && fn.ranges[0].endOffset > target.offset)
    .sort((a, b) => (a.ranges[0].endOffset - a.ranges[0].startOffset) - (b.ranges[0].endOffset - b.ranges[0].startOffset))
  if (!matches.length) throw new Error('Precise coverage did not include the ReactMarkdown render function')
  return matches[0]
}

export function preciseFunctionCount(coverage, target) {
  return preciseFunction(coverage, target).ranges[0].count
}

export function streamingRenderCounts(streamingCoverage, completionCoverage, target) {
  let observed
  try { observed = preciseFunction(streamingCoverage, target) }
  catch (error) { throw new Error(`Streaming coverage: ${error.message}`) }
  if (!Array.isArray(completionCoverage?.result)) throw new Error('Completion coverage is missing or invalid')
  const range = observed.ranges[0]
  const functions = completionCoverage.result.find(script => script.scriptId === target.scriptId)?.functions ?? []
  // takePreciseCoverage resets counts and can omit uncalled functions. Match
  // the already observed exact range; an enclosing bundle is not the parser.
  const completion = functions.find(fn => fn.ranges[0].startOffset === range.startOffset && fn.ranges[0].endOffset === range.endOffset)
  return {
    streamingRenders: range.count,
    completionRenders: completion?.ranges[0].count ?? 0,
    completionFunctionPresent: !!completion,
    coverageTarget: { ...target, startOffset: range.startOffset, endOffset: range.endOffset, functionName: observed.functionName ?? null },
  }
}
