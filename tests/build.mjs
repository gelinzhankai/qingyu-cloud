import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, lstat, rm, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { bundle } from '../scripts/bundle.mjs'

test('发布包只含三页、版本化依赖与许可资源，压缩版本一致', async t=>{
  const tmp = await realpath(tmpdir())
  const out = await mkdtemp(join(tmp,'qingyu-public-'))
  t.after(async()=>{
    assert.equal(await realpath(out),out)
    assert.equal(dirname(out),tmp)
    assert.match(basename(out),/^qingyu-public-[a-zA-Z0-9]{6}$/)
    assert.equal((await lstat(out)).isSymbolicLink(),false)
    await rm(out,{recursive:true})
  })
  const summary=await bundle(out)
  assert.ok(summary.home.jsGzip <= 35*1024)
  assert.ok(summary.home.compressed <= 300*1024)
  const files=(await readdir(out,{recursive:true,withFileTypes:true})).filter(f=>f.isFile())
  for (const f of files) {
    assert.doesNotMatch(f.name,/\.map$|^\.|\.pem$|\.db$|\.env|\.go$|\.md$|^config\.|^operator\./)
    if (f.name.endsWith('.js')||f.name.endsWith('.css')) assert.match(f.name,/-[A-Z0-9]{8}\./)
    if (!f.name.endsWith('.br')) continue
    const base=join(f.parentPath,f.name.slice(0,-3))
    const plain=await readFile(base)
    assert.deepEqual(brotliDecompressSync(await readFile(base+'.br')),plain)
    assert.deepEqual(gunzipSync(await readFile(base+'.gz')),plain)
  }
  for (const name of ['','account/','ops/']) {
    const html=await readFile(join(out,name+'index.html'),'utf8')
    assert.doesNotMatch(html,/127\.0\.0\.1|localhost|id="dock"|http-equiv="refresh"|onclick=/)
    for (const [,url] of html.matchAll(/(?:href|src)="(\/[^"]+?\.(?:js|css|png|webp|svg))(?:#[^"]*)?"/g)) {
      await readFile(join(out,url))
    }
    assert.match(html,/type="module" src="\/[a-z]+\/[a-z]+-[A-Z0-9]{8}\.js"/)
    assert.match(html,/rel="stylesheet" href="\/[a-z]+\/[a-z]+-[A-Z0-9]{8}\.css"/)
  }
})
