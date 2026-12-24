// The value a choice allows that some text names, or undefined: the exact spelling first, then the
// first that differs only in case or in the spaces around it.
export function allowedChoice(allowed: readonly unknown[], text: string): string | undefined {
  const names = allowed.filter(value => typeof value === 'string')
  const plain = text.trim()
  return names.find(name => name === text) ?? names.find(name => name === plain) ?? names.find(name => name.toLowerCase() === plain.toLowerCase())
}
