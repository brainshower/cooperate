import fs from 'node:fs/promises'
import path from 'node:path'
import {simpleGit} from 'simple-git'
import { afterEach, beforeEach, expect, test } from 'vitest'
import {createVcsCapability} from './vcs'
import {addAllowedRoot,removeAllowedRoot} from '../../main/ipc/pathValidation'
import { makeTestTemp } from '../../test/testTempFolder'
let root:string,temp:string
const access={scopeId:'phase17-worktree-links'}
beforeEach(async()=>{
 temp=makeTestTemp('worktree-links-');root=path.join(temp,'repo');await fs.mkdir(root)
 const git=simpleGit(root);await git.init();await git.addConfig('user.name','Fixture');await git.addConfig('user.email','fixture@example.invalid');await fs.writeFile(path.join(root,'README.md'),'fixture');await git.add('README.md');await git.commit('fixture')
 addAllowedRoot(root,access.scopeId)
})
afterEach(async()=>{removeAllowedRoot(root,access.scopeId);await fs.rm(temp,{recursive:true,force:true})})
const vcs=()=>createVcsCapability({env:()=>process.env,scopeId:access.scopeId})
test.each(['/tmp/outside','../outside','.git/config','.cooperate/auth.json','~/.ssh'])('phase17 T-I-095 real git refuses hand-edited unsafe worktree link %s',async link=>{
 const target=path.join(root,'.cooperate/worktrees/check')
 await expect(vcs().worktreeAdd(root,'linked-check',target,{createBranch:true,symlinkPaths:[link]},access)).rejects.toThrow()
 await expect(fs.readdir(path.join(temp))).resolves.toStrictEqual(['repo'])
 const files=await fs.readdir(target)
 expect(files.sort()).toStrictEqual(['.git','README.md'])
})
test('phase17 T-I-095 real git links valid relative artifacts and skips absent sources',async()=>{
 await fs.mkdir(path.join(root,'node_modules'));await fs.writeFile(path.join(root,'node_modules/fixture.txt'),'modules')
 const target=path.join(root,'.cooperate/worktrees/valid')
 await vcs().worktreeAdd(root,'valid-links',target,{createBranch:true,symlinkPaths:['node_modules','absent']},access)
 await expect(fs.readFile(path.join(target,'node_modules/fixture.txt'),'utf8')).resolves.toBe('modules')
 await expect(fs.realpath(path.join(target,'node_modules'))).resolves.toBe(await fs.realpath(path.join(root,'node_modules')))
 await expect(fs.stat(path.join(target,'absent'))).rejects.toMatchObject({code:'ENOENT'})
})
