import { mkdir, mkdtemp, rename, lstat, rm, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { bundle } from './bundle.mjs'

const root=await realpath('.')
const dist=join(root,'dist')
await mkdir(dist,{recursive:true})
if(await realpath(dist)!==dist || (await lstat(dist)).isSymbolicLink())throw new Error('拒绝使用链接目录构建')
const temp=await mkdtemp(join(dist,'site-'))
const summary=await bundle(temp)
const dest=resolve(dist,'public')
if(dest!==join(root,'dist','public')) throw new Error('产物路径无效')
const prev=await lstat(dest).catch(err=>{if(err.code!=='ENOENT')throw err})
if(prev) {
  if(!prev.isDirectory() || prev.isSymbolicLink() || await realpath(dest)!==dest) throw new Error('拒绝覆盖非构建目录')
  await rm(dest,{recursive:true})
}
await rename(temp,dest)
console.table(summary)
