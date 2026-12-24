import { Lexer } from 'yaml'

/** Every comment of a YAML text, with its place. */
export function yamlComments(text: string) {
  const comments: { at: number; text: string }[] = []
  let at = 0
  for (const token of new Lexer().lex(text)) {
    if (token[0] === '#') comments.push({ at, text: token })
    // The lexer's own marks (a document's start, a plain text's start, a flow's broken end) aren't in the text.
    if (!/^[\u0002\u0018\u001f]$/.test(token)) at += token.length
  }
  return comments
}
