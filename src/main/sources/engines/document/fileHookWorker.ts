import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { runInSandbox } from '../../../actions/extensionSandbox'
import { BYTE_API_BOOTSTRAP } from '../../../actions/sandboxProgram'
import { SourceError } from '../../fileSafety'
import { englishT } from '../../../../shared/i18n'

// A file hook (a document parser or a custom connector) runs in the extension
// sandbox (actions/extensionSandbox.ts): its own process with no filesystem,
// network or child processes. Module resolution and byte codecs live outside the
// installed realm. The realm receives primitive strings across this boundary,
// never a host object/function result.
export async function runFileHook(folder:string,module:string,script:string,bytes:Uint8Array,timeout=15_000):Promise<unknown> {
  const fail=(message:string)=>new SourceError('contract',message)
  let root:string
  try { root=await realpath(folder) } catch(error) { throw fail(String((error as Error).message)) }
  const result=await runInSandbox({
    key:'extension:'+root, root, timeoutMs:timeout, label:`${path.basename(root)}:parser:${module}`,
    imports:{bareImport:englishT('officeFiles:document.hook.bareImport'),outside:englishT('officeFiles:document.hook.outside')},
    job:{kind:'module',entry:'import * as hook from '+JSON.stringify('./'+module)+'\n'+script,entryIdentifier:path.join(root,'<host>'),exportName:'result',
      bytes,bootstrap:BYTE_API_BOOTSTRAP,timeout,bareImport:englishT('officeFiles:document.hook.bareImport')},
    errors:{timeout:()=>fail(englishT('officeFiles:document.hook.timeout')),stopped:()=>fail(englishT('officeFiles:document.hook.stopped')),outOfMemory:()=>fail(englishT('officeFiles:document.hook.outOfMemory'))},
  })
  if(!result.ok) throw fail(result.message)
  return result.value
}
