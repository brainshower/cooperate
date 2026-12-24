import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
const run = promisify(execFile)
let cached: Promise<string[] | null> | undefined
export function installedFonts(): Promise<string[] | null> {
  // Failure is unknown, not a successfully read empty list.
  return (cached ??= readFonts().catch(() => {
    cached = undefined
    return null
  }))
}
async function readFonts(): Promise<string[]> {
  let families: string[]
  if (process.platform === 'darwin') {
    const { stdout } = await run('system_profiler', ['SPFontsDataType', '-json'], {
      maxBuffer: 32 * 1024 * 1024,
      timeout: 180_000,
    })
    const data = JSON.parse(stdout) as {
      SPFontsDataType?: Array<{ typefaces?: Array<{ family?: string; enabled?: string }> }>
    }
    families =
      data.SPFontsDataType?.flatMap(
        (font) =>
          font.typefaces?.flatMap((face) =>
            face.family && face.enabled !== 'no' ? [face.family] : []
          ) ?? []
      ) ?? []
  } else if (process.platform === 'win32') {
    const { stdout } = await run(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        'Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families.Name',
      ],
      { timeout: 20_000 }
    )
    families = stdout.split(/\r?\n/)
  } else {
    const { stdout } = await run('fc-list', ['--format', '%{family}\n'], { timeout: 20_000 })
    families = stdout.split(/[\n,]/)
  }
  return [...new Set(families.map((font) => font.trim()).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b)
  )
}
