// The semver comparison lives in shared/ (the renderer's Server section compares
// releases too, phase 23 REQ-021); main's importers keep this path.
export { compareSemver, isPrereleaseVersion } from '../shared/semver'
