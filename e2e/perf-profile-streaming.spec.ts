import { profileTest as test } from './fixtures/profileLane'
import { optimizationStreaming } from './fixtures/profileOptimizationStreaming'

test.describe('long streaming profile', () => {
  test.skip(process.env.PROFILE_LONG_STREAM !== '1', 'Set PROFILE_LONG_STREAM=1')
  test('long streamed Markdown reply CPU and render counts', async ({ profile }) => {
    test.setTimeout(180_000)
    await optimizationStreaming(profile, false)
  })
})

test.describe('browser churn profile', () => {
  test.skip(process.env.PROFILE_BROWSER_CHURN !== '1', 'Set PROFILE_BROWSER_CHURN=1')
  test('browser overlay sync during background churn', async ({ profile }) => {
    test.setTimeout(180_000)
    await optimizationStreaming(profile, true)
  })
})
