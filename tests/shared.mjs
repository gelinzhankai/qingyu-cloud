import { test } from 'node:test'
import assert from 'node:assert/strict'
import { api } from '../web/shared/api.js'
import { esc, icon, dateTime, money, qr } from '../web/shared/html.js'

test('模板中的用户内容不会变成 HTML', () => {
  assert.equal(esc('"><a x=\'y\'>&'), '&quot;&gt;&lt;a x=&#39;y&#39;&gt;&amp;')
  assert.equal(esc(null), '')
  assert.equal(money(2900), '¥29')
  assert.equal(money(2990), '¥29.90')
  assert.match(dateTime(1704038400),/2024.*01.*01.*00:00/)
  assert.match(icon('arrow-right'), /<svg.*width="20"/)
  assert.equal(icon('constructor'), '')
})

test('请求不携带跨站凭证、不缓存、不把 HTML 错误当成正常数据',async t=>{
  const calls=[]
  const stub=async (path,options)=>{calls.push([path,options]);return Response.json({ok:true})}
  t.mock.method(globalThis,'fetch',stub)
  await api('/orders')
  await api('/orders',{planId:'plus'})
  assert.equal(calls[0][0],'/api/orders')
  assert.equal(calls[0][1].credentials,'same-origin')
  assert.equal(calls[0][1].cache,'no-store')
  assert.equal(calls[1][1].headers['X-QY-Request'],'1')
  assert.equal(calls[1][1].method,'POST')
  await assert.rejects(api('https://other.example/'))
  await assert.rejects(api('/../other'))
  globalThis.fetch.mock.mockImplementation(async()=>Response.json({error:'请登录',code:'unauthorized'},{status:401}))
  await assert.rejects(api('/orders'),{message:'请登录',status:401,code:'unauthorized'})
  globalThis.fetch.mock.mockImplementation(async()=>new Response('<html>oops</html>'))
  await assert.rejects(api('/orders'))
})

test('二维码本地生成，绝不发起网络请求',async t=>{
  t.mock.method(globalThis,'fetch',()=>assert.fail('网络请求'))
  assert.match(await qr('https://example.test/abc'), /^data:image\/png;base64,/)
})
test('跨窗口换号时，后续私有请求带上原始账号标识',async t=>{
 const calls=[]
 t.mock.method(globalThis,'fetch',async(path,opt)=>{
  calls.push(opt.headers)
  if(path==='/api/session')return Response.json({user:{id:'initial-account'}})
  return Response.json({ok:true})
 })
 await api('/session')
 await api('/orders')
 await api('/tickets',{body:'test'},{expectedUserId:'form-owner'})
 await api('/plans')
 await api('/logout',{})
 await api('/orders')
 assert.deepEqual(calls.map(h=>h['X-QY-Account']),[undefined,'initial-account','form-owner',undefined,'initial-account',undefined])
})
