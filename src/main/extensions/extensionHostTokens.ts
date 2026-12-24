// Every reverse-endpoint token CoOperate mints in this process: the live ones
// and the most recent retired ones (a disposed or replaced endpoint's token can
// still turn up in a later error or log line). The journal redacts them all as
// known secret values (Optimization Capture REQ-007 AC1) and reads this list on
// every event, so a token minted after capture started is covered from its
// first use. No imports: the journal's capture runtime reads it without pulling
// in the endpoint manager's module graph.
const liveTokens = new Set<string>()
const retiredTokens: string[] = []
const RETIRED_TOKEN_LIMIT = 256

export function issueCateApiToken(token: string): string {
  liveTokens.add(token)
  return token
}

export function retireCateApiToken(token: string): void {
  if (!liveTokens.delete(token)) return
  retiredTokens.push(token)
  if (retiredTokens.length > RETIRED_TOKEN_LIMIT) retiredTokens.shift()
}

export function cateApiTokenRedactionValues(): string[] {
  return [...liveTokens, ...retiredTokens]
}
