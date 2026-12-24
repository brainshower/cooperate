// Test Plan: optimization-capture §4.1.7
import { expect, test } from 'vitest'
import { createJournalRedactor } from './redact'

test('T-U-24.1.10 redacts known and shaped secrets at every depth and handles unreadable values', () => {
  const redact = createJournalRedactor({ home: '/home/synthetic', secrets: ['synthetic-secret'] })
  const input = {
    message: 'synthetic-secret sk-0123456789abcdef ghp_0123456789abcdef Bearer abc123 eyJabc.eyJdef.signature key=abc token=def password=ghi',
    url: 'https://example.test/read?foo=private#result',
    path: '/home/synthetic/folder',
    otherUser: '/home/synthetic-other/folder',
    nested: [{ to: 'synthetic@example.test', code: 'missing-key', count: 3, id: 'evt_01A260F8120074458F6D035852' }],
    get unreadable() { throw new Error('fixture') }
  }
  expect(redact(input)).toStrictEqual({
    message: '[redacted] [redacted] [redacted] Bearer [redacted] [redacted] key=[redacted] token=[redacted] password=[redacted]',
    url: 'https://example.test/read#result',
    path: '~/folder',
    otherUser: '/home/synthetic-other/folder',
    nested: [{ to: '[redacted]', code: 'missing-key', count: 3, id: 'evt_01A260F8120074458F6D035852' }],
    unreadable: '[unreadable]'
  })
  const cyclic: { loop?: unknown } = {}
  cyclic.loop = cyclic
  expect(redact(cyclic)).toStrictEqual({ loop: '[unreadable]' })
})

test('T-U-24.1.10 redacts secret pairs whose name ends in a secret word, in shell, flag and JSON forms', () => {
  const redact = createJournalRedactor({ home: '/home/synthetic', secrets: [] })
  const shapes = {
    'GITHUB_TOKEN=abc123def git push': 'GITHUB_TOKEN=[redacted] git push',
    'export api_key=abc123 && run': 'export api_key=[redacted] && run',
    'curl "https://example.test/x" -d access_token=zzz': 'curl "https://example.test/x" -d access_token=[redacted]',
    'DB_PASSWORD=hunter2 ./start': 'DB_PASSWORD=[redacted] ./start',
    'OPENAI_API_KEY=xyz npm test': 'OPENAI_API_KEY=[redacted] npm test',
    'apiKey=abc accessToken=def clientSecret=ghi': 'apiKey=[redacted] accessToken=[redacted] clientSecret=[redacted]',
    'tool --api-key=abc --db.password="two words"': 'tool --api-key=[redacted] --db.password=[redacted]',
    'MYSQL_PWD=x DB_PASS=z': 'MYSQL_PWD=[redacted] DB_PASS=[redacted]',
    'failed: {"api_key": "abc", "token":"d\\"ef", "code": "missing-key"}': 'failed: {"api_key": "[redacted]", "token":"[redacted]", "code": "missing-key"}'
  }
  for (const [input, expected] of Object.entries(shapes)) expect(redact(input)).toBe(expected)
})

test('T-U-24.1.10 leaves ids, codes and names that only contain a secret word untouched', () => {
  const redact = createJournalRedactor({ home: '/home/synthetic', secrets: [] })
  const kept = [
    'tokenizer_id=42 keyboard=us monkey=banana hotkey=F5 bypass=1 compass=n',
    'session=ses_01A260F8120074458F6D035124 toolCall=call_01A260F8 secret_id=evt_01A260F8120074458F6D035852',
    'code=missing-key reason=token-expired count=3'
  ]
  for (const input of kept) expect(redact(input)).toBe(input)
})

test('T-U-24.1.10 redacts an 80 KB unbroken string quickly and leaves it unchanged', () => {
  const redact = createJournalRedactor({ home: '/home/synthetic', secrets: ['synthetic-secret'] })
  const runs = {
    letters: 'r'.repeat(80_000),
    dotted: 'a.'.repeat(40_000),
    dashed: 'a-'.repeat(40_000),
    names: 'a.b-c_'.repeat(13_334),
    schemes: 'a://'.repeat(20_000),
    addresses: 'https://fixture.test/p'.repeat(3_637),
  }
  for (const [shape, input] of Object.entries(runs)) {
    const started = performance.now()
    const output = redact(input)
    const elapsed = performance.now() - started
    expect(output, shape).toBe(input)
    expect(elapsed, shape).toBeLessThan(200)
  }
  // A query at the end of such a run is still removed, and a secret in it still redacted.
  const long = 'https://fixture.test/' + 'p'.repeat(80_000)
  const started = performance.now()
  expect(redact(`${long}?api_key=synthetic-value then synthetic-secret`)).toBe(`${long} then [redacted]`)
  expect(performance.now() - started).toBeLessThan(200)
})

test('T-U-24.1.10 keeps the address forms it stripped before: the query goes, text around the address stays', () => {
  const redact = createJournalRedactor({ home: '/home/synthetic', secrets: [] })
  const shapes = {
    'open https://fixture.test/a?b=1 now': 'open https://fixture.test/a now',
    'url=https://fixture.test/a?b=1#c': 'url=https://fixture.test/a#c',
    '(see "https://fixture.test/a?b=1")': '(see "https://fixture.test/a")',
    'x.https://fixture.test/a?b=1': 'x.https://fixture.test/a',
    'git+ssh://fixture.test/repo?ref=main': 'git+ssh://fixture.test/repo',
    'https://fixture.test/a?b=1?c=2': 'https://fixture.test/a',
    'what? why? 1://x?y': 'what? why? 1://x?y',
    'plain?question no scheme': 'plain?question no scheme',
  }
  for (const [input, expected] of Object.entries(shapes)) expect(redact(input), input).toBe(expected)
})

test('T-U-24.1.10 redacts a whole secret pair value that holds #, ; or , up to whitespace, a closing quote or the end', () => {
  const redact = createJournalRedactor({ home: '/home/synthetic', secrets: [] })
  const shapes = {
    'DB_PASSWORD=hun#ter2 x': 'DB_PASSWORD=[redacted] x',
    'password=a,b x': 'password=[redacted] x',
    'token=ab;cd': 'token=[redacted]',
    'run "DB_PASSWORD=hun#ter2" now': 'run "DB_PASSWORD=[redacted]" now',
    'env \'api_key=x;y,z\' --flag': 'env \'api_key=[redacted]\' --flag',
    'mode=fast,token=ab;cd done': 'mode=fast,token=[redacted] done',
    // A quote inside an unquoted value, or an opening quote that never closes, hides the rest too.
    'password=ab\'cd x': 'password=[redacted] x',
    'password="hun ter2': 'password=[redacted] ter2',
    'token=`abc` x': 'token=[redacted] x',
    'run `DB_PASSWORD=x;y` now': 'run `DB_PASSWORD=[redacted]` now',
    'sh -c "export TOKEN=ab;c" && ls': 'sh -c "export TOKEN=[redacted]" && ls',
    'say \'api_key=x,y\'': 'say \'api_key=[redacted]\'',
    // Text glued to the closing quote belongs to the same value.
    'KEY_TOKEN="abc"def x': 'KEY_TOKEN=[redacted] x',
    'password=\'ab\'cd x': 'password=[redacted] x',
    // Glued parts run on to whitespace, as an unquoted value does.
    'TOKEN="abc"d,ef x': 'TOKEN=[redacted] x',
    'TOKEN="abc"\'def\' x': 'TOKEN=[redacted] x',
    // The quote closing an enclosing command, or the next JSON string, is not part of the value.
    'sh -c \'export TOKEN="abc"\' && echo \'done\'': 'sh -c \'export TOKEN=[redacted]\' && echo \'done\'',
    'bash -c \'export API_KEY="x"\' \'arg two\'': 'bash -c \'export API_KEY=[redacted]\' \'arg two\'',
    '{"cmd": "DB_PASSWORD=\'x\'", "user": "bob"}': '{"cmd": "DB_PASSWORD=[redacted]", "user": "bob"}',
  }
  for (const [input, expected] of Object.entries(shapes)) expect(redact(input), input).toBe(expected)
})

test('T-U-24.1.10 in a URL query a secret value still ends at the next & or #, so the pairs after it stay', () => {
  const redact = createJournalRedactor({ home: '/home/synthetic', secrets: [] })
  const shapes = {
    // No scheme, so the query stays and only the secret value goes.
    'fixture.test/cb?code=1&access_token=abc#frag': 'fixture.test/cb?code=1&access_token=[redacted]#frag',
    'form a=1&password=x;y&b=2': 'form a=1&password=[redacted]&b=2',
    // With a scheme the whole query is stripped first, as before.
    'open https://fixture.test/cb?token=ab#cd&x=1 now': 'open https://fixture.test/cb#cd&x=1 now',
  }
  for (const [input, expected] of Object.entries(shapes)) expect(redact(input), input).toBe(expected)
})

test('T-U-24.1.10 stays linear on long runs of pairs and of secret values', () => {
  const redact = createJournalRedactor({ home: '/home/synthetic', secrets: [] })
  const runs = {
    pairs: 'a=b,'.repeat(20_000),
    secrets: 'token=' + 'x#'.repeat(40_000),
    equals: 'a='.repeat(40_000),
    unclosedQuotes: 'token="x '.repeat(10_000),
    quotedPairs: '"token=x" '.repeat(10_000),
  }
  for (const [shape, input] of Object.entries(runs)) {
    const started = performance.now()
    redact(input)
    expect(performance.now() - started, shape).toBeLessThan(200)
  }
  expect(redact(runs.secrets)).toBe('token=[redacted]')
})
