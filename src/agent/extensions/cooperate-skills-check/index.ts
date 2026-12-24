// Runs only in a disposable pi process. Its bootstrap cwd/agentDir are empty
// scratch directories, so startup cannot load workspace extensions or packages.
import { readFileSync, writeFileSync } from 'node:fs'
import { SettingsManager, DefaultPackageManager, loadSkills, parseFrontmatter } from '@earendil-works/pi-coding-agent'
import { ENV_NAMES } from '../../../shared/processEnvNames'

export default async function(): Promise<void> {
  const raw = process.env[ENV_NAMES.SKILLS_CHECK_INPUT]
  if (!raw) return
  const input = JSON.parse(raw) as { cwd: string; agentDir: string; skills: string[]; terminalOnly?: string[]; output: string }
  try {
    const settingsManager = SettingsManager.inMemory({ skills: input.skills })
    const manager = new DefaultPackageManager({ cwd: input.cwd, agentDir: input.agentDir, settingsManager })
    const resolved = await manager.resolve(async () => 'skip')
    const loaded = loadSkills({ cwd: input.cwd, agentDir: input.agentDir, skillPaths: resolved.skills.filter(s => s.enabled).map(s => s.path), includeDefaults: false })
    const files = resolved.skills.map(s => {
      try {
        const content = readFileSync(s.path, 'utf8')
        let frontmatter: Record<string, unknown> = {}
        try { frontmatter = parseFrontmatter(content).frontmatter } catch { /* pi diagnostics own invalid YAML */ }
        const validation = input.terminalOnly?.includes(s.path) ? loadSkills({cwd:input.cwd,agentDir:input.agentDir,skillPaths:[s.path],includeDefaults:false}) : undefined
        if(validation) loaded.diagnostics.push(...validation.diagnostics)
        return { path: s.path, enabled: s.enabled, content, frontmatter, ...(validation?{validated:validation.skills.length>0}:{}) }
      } catch (error) { return { path: s.path, enabled: s.enabled, error: String(error) } }
    })
    writeFileSync(input.output, JSON.stringify({ ok: true, files, loaded: loaded.skills, diagnostics: loaded.diagnostics }))
  } catch (error) {
    writeFileSync(input.output, JSON.stringify({ ok: false, error: String(error) }))
  }
  // Exit before pi constructs a chat or model runtime. console/stdout are
  // redirected during extension initialization; the scratch result is the IPC.
  process.exit(0)
}
