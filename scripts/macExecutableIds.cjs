// =============================================================================
// macExecutableIds — give the Mac app's programs a Mach-O UUID of their own.
//
// Every Electron app ships Electron's prebuilt programs, renamed, so its main
// program and helpers carry the same LC_UUID as Electron.app and every other
// Electron app. macOS's Local Network privacy (macOS 15) tells apps apart by that
// UUID: CoOperate's programs matched an earlier "Electron" entry, so macOS never
// asked about CoOperate and turned its connections to home-network addresses
// away at once ("No route to host"). Measured on a MacBook Pro, macOS 15.8.3,
// 2026-12-13: the same program with its own UUID was asked about, allowed, and
// connected (Always-On Server Fixes REQ-007, GAP-049).
//
// The UUID is made from the app id and the program's name (and CPU type), so it
// stays the same from build to build and an Allow given once keeps applying. It
// is written after packing and before signing (electron-builder's afterPack), so
// the signature covers it.
// =============================================================================

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const MH_MAGIC_64 = 0xfeedfacf
const FAT_MAGIC = 0xcafebabe
const FAT_MAGIC_64 = 0xcafebabf
const LC_UUID = 0x1b

/** A version-4 style UUID's 16 bytes from a seed: stable for the same seed. */
function uuidFromSeed(seed) {
  const bytes = crypto.createHash('sha256').update(seed).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  return Buffer.from(bytes)
}

/** Overwrites the LC_UUID of the 64-bit Mach-O slice at `offset`; returns the new UUID. */
function patchSlice(buffer, offset, seed) {
  if (buffer.readUInt32LE(offset) !== MH_MAGIC_64) throw new Error(`not a 64-bit Mach-O slice at ${offset}`)
  const cpuType = buffer.readInt32LE(offset + 4)
  const ncmds = buffer.readUInt32LE(offset + 16)
  let at = offset + 32
  for (let i = 0; i < ncmds; i++) {
    const cmd = buffer.readUInt32LE(at)
    const size = buffer.readUInt32LE(at + 4)
    if (cmd === LC_UUID) {
      const uuid = uuidFromSeed(`${seed}:${cpuType}`)
      uuid.copy(buffer, at + 8)
      return uuid
    }
    if (size < 8) break
    at += size
  }
  throw new Error('the program has no LC_UUID')
}

/** Gives every slice of a thin or universal Mach-O buffer a UUID made from `seed`.
 *  Returns the new UUIDs, one per slice. */
function setMachOUuids(buffer, seed) {
  const magic = buffer.readUInt32BE(0)
  if (magic !== FAT_MAGIC && magic !== FAT_MAGIC_64) return [patchSlice(buffer, 0, seed)]
  const count = buffer.readUInt32BE(4)
  const uuids = []
  for (let i = 0; i < count; i++) {
    const offset = magic === FAT_MAGIC_64
      ? Number(buffer.readBigUInt64BE(8 + i * 32 + 8))
      : buffer.readUInt32BE(8 + i * 20 + 8)
    uuids.push(patchSlice(buffer, offset, seed))
  }
  return uuids
}

/** The app's own programs: the main one and each helper app's. */
function appPrograms(appPath) {
  const programs = []
  const macos = path.join(appPath, 'Contents', 'MacOS')
  for (const name of fs.readdirSync(macos)) programs.push(path.join(macos, name))
  const frameworks = path.join(appPath, 'Contents', 'Frameworks')
  for (const entry of fs.existsSync(frameworks) ? fs.readdirSync(frameworks) : []) {
    if (!entry.endsWith('.app')) continue
    const helperMacos = path.join(frameworks, entry, 'Contents', 'MacOS')
    for (const name of fs.readdirSync(helperMacos)) programs.push(path.join(helperMacos, name))
  }
  return programs
}

/** Gives each of the app's programs its own stable UUID. */
function setAppProgramIds(appPath, appId) {
  const changed = []
  for (const program of appPrograms(appPath)) {
    const buffer = fs.readFileSync(program)
    setMachOUuids(buffer, `${appId}:${path.basename(program)}`)
    fs.writeFileSync(program, buffer)
    changed.push(path.basename(program))
  }
  return changed
}

/** electron-builder afterPack hook: Mac builds only. */
async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin' && context.electronPlatformName !== 'mas') return
  const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  const changed = setAppProgramIds(appPath, context.packager.appInfo.id)
  console.log(`[package] own program ids for ${changed.length} programs: ${changed.join(', ')}`)
}

module.exports = { afterPack, setMachOUuids, setAppProgramIds, uuidFromSeed }
