// Remote servers' browser stores on this computer (REQ-016). Clear data and
// Clear research data reach them too: a person pressing Clear data expects
// every sign-in gone, not only local workspaces' (Matt, 2026-12-04).
import { readdirSync } from 'fs'
import { REMOTE_PARTITION_PREFIX } from '../../shared/browserPartition'

const PERSIST = 'persist:'
const REMOTE_RESEARCH_PREFIX = `${REMOTE_PARTITION_PREFIX}research-`

/** Every remote store that has data on disk, split by jar. Electron keeps a
 *  `persist:<name>` store in `<userData>/Partitions/<name>`. */
export function remoteBrowserStoresOnDisk(partitionsDir: string): { signedIn: string[]; research: string[] } {
  let names: string[]
  try { names = readdirSync(partitionsDir) } catch { return { signedIn: [], research: [] } }
  const stores = names.map(n => `${PERSIST}${n}`).filter(p => p.startsWith(REMOTE_PARTITION_PREFIX))
  return {
    signedIn: stores.filter(p => !p.startsWith(REMOTE_RESEARCH_PREFIX)),
    research: stores.filter(p => p.startsWith(REMOTE_RESEARCH_PREFIX)),
  }
}
