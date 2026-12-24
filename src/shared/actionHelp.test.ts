// Test Plan: extension-sources §4.9.1
import { describe, expect, it } from 'vitest'
import type { ExtensionDeclaration } from './extensionDeclaration'
import { BRAND } from './brand'
import { CLI_RESOURCES, cliText } from './i18n/cliText'
import { actionHelp, extensionHelp, extensionIndex, formatActionHelp, formatExtensionHelp, formatIndex } from './actionHelp'

const declaration: ExtensionDeclaration = {
  id:'crm',name:'CRM',whenToUse:'Keep contacts. Another sentence.',panels:[],cateApi:[],reads:[],changes:[],
  data:{formatVersion:1,newItemsIn:'workspace',recordKinds:{},itemKinds:{},settings:{}},
  sources:{contacts:{kind:'spreadsheet',access:'read-write',title:'Contacts sheet',meaning:'People the CRM shows.',formats:['xlsx'],contract:'sources/contacts.json'}},
  actions:{'log-call':{title:'Log call',description:'Log a call.',access:'write',uses:['contacts'],
    inputs:{contact:{type:'record',in:'contacts',required:true,meaning:'Which contact'},notes:{type:'markdown',meaning:'Call notes'}},
    returns:{type:'record',of:'contacts',meaning:'The updated contact'},errors:{duplicate:'Already logged.'},
    examples:[{meaning:'Record my call',input:{contact:'jane@example.org'},then:[]},{meaning:'Private test',input:{contact:'private'},help:false,then:[]}] }},
  skills:[{folder:'skills/follow-ups',name:'follow-ups',description:'Write a good follow-up.',for:['log-call'],trials:[{request:'Log my call',expect:['log-call']}]}],
}

describe('schema-generated extension help',()=>{
  it('T-U-107 renders extension usage, input types, returns, errors, pairs of examples and skills from one model',()=>{
    const detail=actionHelp(declaration,'log-call',{contacts:'email'})!
    const screen=extensionHelp(declaration,4,{contacts:'email'})
    const summary=formatExtensionHelp(screen)
    for (const line of [cliText('actionHelp.nameAndVersion',{name:'CRM',version:4}),'log-call --contact <email> [--notes <markdown>]','Contacts sheet, read-write','follow-ups',cliText('actionHelp.more',{command:`${BRAND.pinned.cliCommand} crm <action> --help`})]) expect(summary).toContain(line)
    const text=formatActionHelp(detail)
    for (const line of ['Which contact',`(${cliText('actionHelp.required')})`,`(${cliText('actionHelp.optional')})`,'The updated contact','duplicate: Already logged.','open-elsewhere','Record my call','cooperate crm log-call','{"contact":"jane@example.org"}','follow-ups']) expect(text).toContain(line)
    expect(detail.examples).toHaveLength(1)
    expect(detail.inputs[0]).toMatchObject({name:'contact',type:'record',required:true})
    expect(actionHelp(declaration,'missing')).toBeNull()
  })
  it('T-U-107 lists the errors that come from the sources an action uses: a server, and a file not yet created',()=>{
    const server={kind:'mcp' as const,access:'read-write' as const,title:'Member list',meaning:'Names',tools:{read:['list_names'],write:['add_name']}}
    const withSources:ExtensionDeclaration={...declaration,
      sources:{...declaration.sources,members:server,log:{...declaration.sources!.contacts,starts:'new-file'} as NonNullable<ExtensionDeclaration['sources']>[string]},
      actions:{
        list:{title:'List',description:'List members.',access:'read',uses:['members'],returns:{type:'records',of:'members',meaning:'The members'}},
        add:{title:'Add',description:'Add a member.',access:'write',uses:['members'],returns:{type:'nothing',meaning:'Added'}},
        note:{title:'Note',description:'Write to the log.',access:'write',uses:['log'],returns:{type:'nothing',meaning:'Written'}},
      }}
    const errors=(id:string)=>actionHelp(withSources,id)!.errors as Record<string,string>
    const serverErrors={
      'approval-required':cliText('actionErrors.approvalRequired'),
      'unreachable':cliText('actionErrors.unreachable'),
      'no-access':cliText('actionErrors.noAccess'),
    }
    expect(errors('list')).toMatchObject(serverErrors)
    expect(errors('list')).not.toHaveProperty('not-undoable')
    expect(errors('add')).toMatchObject({...serverErrors,'not-undoable':cliText('actionErrors.notUndoable')})
    expect(errors('add')['not-undoable']).toContain(BRAND.name)
    // The product name comes from the brand registry, never typed into the text.
    expect(CLI_RESOURCES.actionErrors.notUndoable).toBe('Changes made on the server can\'t be undone from {{appName}}.')
    expect(errors('note')).toMatchObject({'no-file':cliText('actionErrors.noFile')})
    expect(errors('note')).not.toHaveProperty('unreachable')
    expect(actionHelp(declaration,'log-call')!.errors).not.toHaveProperty('no-file')
  })
  it('T-U-108 keeps implicit actions, takes the first sentence and omits hidden examples',()=>{
    expect(extensionHelp({...declaration,actions:{}},1).actions.map(a=>a.id)).toStrictEqual(['undo','refresh'])
    const undo=actionHelp(declaration,'undo')!
    expect(undo).toMatchObject({title:cliText('actionHelp.undo.title'),description:cliText('actionHelp.undo.description'),returns:{meaning:cliText('actionHelp.undo.returns')}})
    expect(undo.errors).toMatchObject({'changed-since':cliText('actionErrors.undoChangedSince'),'write-failed':cliText('actionErrors.writeFailed'),'item-required':cliText('actionErrors.itemRequired')})
    expect(actionHelp(declaration,'refresh')!.errors).not.toHaveProperty('write-failed')
    expect(formatActionHelp(actionHelp(declaration,'log-call')!)).not.toContain('Private test')
    expect(extensionIndex([declaration])).toStrictEqual([{id:'crm',whenToUse:'Keep contacts.'}])
    expect(formatIndex(extensionIndex([{...declaration,id:'map'}]))).toContain('cooperate extension call map <action>')
  })
})
