// The artifact data block limit (Artifacts REQ-015), on its own so the artifact
// frame can read it without importing artifacts.ts, whose registry-built names
// would otherwise be bundled into the frame and so into every exported artifact
// (REQ-023.2).

/** The data block limit (REQ-015). */
export const ARTIFACT_DATA_LIMIT_BYTES = 1024 * 1024
