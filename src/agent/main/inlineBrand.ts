import { applyBrandTokens, BRAND } from '../../shared/brand'
import { ENV_NAMES } from '../../shared/processEnvNames'

/** Bundled extensions run from the workspace's agent dir, where an
 *  app-relative import does not resolve. Inline the brand registry and the
 *  handed-over env names they import, and fill the brand tokens in their
 *  manifests. */
export function inlineBrand(source: string): string {
  return applyBrandTokens(source
    .replace(
      /import \{ BRAND \} from ['"](?:\.\.\/)+shared\/brand['"]/,
      `const BRAND = ${JSON.stringify(BRAND)} as const`,
    )
    .replace(
      /import \{ ENV_NAMES \} from ['"](?:\.\.\/)+shared\/processEnvNames['"]/,
      `const ENV_NAMES = ${JSON.stringify(ENV_NAMES)} as const`,
    ))
}
