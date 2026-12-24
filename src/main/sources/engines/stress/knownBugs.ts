/** Real engine faults the public collections show (REQ-058 criterion 8). Each stays in the corpus and is
 * expected to keep failing the way it does until the engine is fixed; when a fix lands the matching
 * test says so, and the entry is deleted. Keyed by corpus name (a collection file), by
 * `file :: variant` (a generated variant, spreadsheet.variants.stress.test.ts) or by a `made-up: ` name
 * (a small file the test builds); the text is the evidence. */
export const knownBugs: Record<string, string> = {}
