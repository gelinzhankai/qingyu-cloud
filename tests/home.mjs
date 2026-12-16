import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { buildSync } from 'esbuild'
import { JSDOM, VirtualConsole } from 'jsdom'
import sharp from 'sharp'

// Browsers own layout, visibility, codecs and clocks. Exercise the production
// bundle on the real HTML. Mock only those boundaries and same-origin HTTP.
const html = 'web/home/index.html', entry = 'web/home/index.js'
const source = existsSync(entry) ? buildSync({
  entryPoints: [entry], bundle: true, write: false, format: 'iife', target: 'es2022'
}).outputFiles[0].text : ''
const h = 887, edge = h * 2
const now = Math.floor(Date.now() / 1000)
const day = 86400
const plans = [
  {id:'light', name:'轻享', gb:110, priceFen:3190, active:true, version:1},
  {id:'plus', name:'畅享', gb:240, priceFen:5230, active:true, version:3},
  {id:'max', name:'尽享', gb:320, priceFen:7200, active:true, version:2}
]
const info = {
  version:1, notice:'例行检查',
  lines:[
    {id:'primary',name:'直连',status:'maintenance',detail:'维护到上午',checkedAt:now-120},
    {id:'backup',name:'备用',status:'ok',detail:'旧检查结果',checkedAt:now-day-1}
  ],
  apps:[
    {id:'chatgpt',name:'ChatGPT',status:'routed',detail:'仅核验网页出口',checkedAt:now-180},
    {id:'claude',name:'Claude',status:'reachable',detail:'仅核验网页连接',checkedAt:now-120},
    {id:'gemini',name:'Gemini',status:'routed',detail:'过期观察',checkedAt:now-day*8},
    {id:'aistudio',name:'AI Studio',status:'reachable',detail:'',checkedAt:now-120},
    {id:'notebooklm',name:'NotebookLM',status:'routed',detail:'未记录时间',checkedAt:0}
  ]
}
const responses = { '/api/plans':{plans}, '/api/session':{user:null}, '/api/info':info }

async function home(t, {data={}, reduced=false, viewport=h, noObserver=false, setup}={}) {
  const errors=[], queue=new Map()
  let id=0, clock=0, stamp=0
  const observers=new Set()
  const console = new VirtualConsole()
  console.on('jsdomError', e => errors.push(e.message))
  const {window:w} = new JSDOM(existsSync(html) ? readFileSync(html,'utf8') : '', {
    virtualConsole:console, pretendToBeVisual:true, runScripts:'outside-only',
    url:'https://cloud.test/?clean=0&demo=chatgpt&chapter=price'
  })
  const d=w.document
  t.after(() => { w.close(); assert.deepEqual(errors,[]) })
  w.fetch = async (path, options) => {
    const url=new URL(path,w.location.href)
    assert.equal(url.origin,'https://cloud.test')
    assert.equal(options?.method ?? 'GET','GET')
    const body=({...responses,...data})[url.pathname]
    return Response.json(body ?? {error:'暂不可用',code:'unavailable'},{status:body?200:503})
  }
  w.Response=Response
  w.matchMedia = () => ({matches:reduced, addEventListener(){}, removeEventListener(){}})
  w.IntersectionObserver = class {
    constructor(fn) { this.fn=fn }
    observe(target) {
      const show=ratio=>this.fn([{target,isIntersecting:ratio>0,intersectionRatio:ratio}])
      if (target.matches('.reel')) {
        this.notify = show
        observers.add(this)
      }
      else show(1)
    }
    unobserve(el) { if (el.matches('.reel')) observers.delete(this) }
    disconnect() { observers.delete(this) }
  }
  if (noObserver) delete w.IntersectionObserver
  w.HTMLDialogElement.prototype.showModal = function(){this.open=true}
  w.HTMLDialogElement.prototype.close = function(){this.open=false;this.dispatchEvent(new w.Event('close'))}
  w.HTMLCanvasElement.prototype.getContext = () => null
  w.innerHeight=viewport
  Object.defineProperties(w.HTMLElement.prototype,{
    clientWidth:{get(){return 1774}}, clientHeight:{get(){return h}},
    offsetWidth:{get(){return this.matches('.flight') ? 800 : 1774}},
    offsetHeight:{get(){return this.matches('.flight') ? 800 : h}},
    offsetLeft:{get(){return this.matches('.flight') ? 850 : 0}},
    offsetTop:{get(){return this.matches('.flight') ? 70 : 0}}
  })
  w.HTMLElement.prototype.getBoundingClientRect=function(){
    const top=(this.matches('.use-anywhere') ? 3*h : this.matches('.price,.reel') ? 4*h : 0)-w.scrollY
    return {top, left:0, height:this.offsetHeight, width:this.offsetWidth, bottom:top+this.offsetHeight}
  }
  w.scrollTo = pos => { w.scrollY=pos.top; w.dispatchEvent(new w.Event('scroll')) }
  w.requestAnimationFrame = fn => { queue.set(++id,fn);return id }
  w.cancelAnimationFrame = n => queue.delete(n)
  w.performance.now = () => clock
  const tick=(ms=1000/60)=>{
    clock+=ms
    const callbacks=[...queue.values()]
    queue.clear()
    callbacks.forEach(fn=>fn(clock))
  }
  const finish=()=>{
    for(let i=0;i<150 && queue.size;i++) tick()
    assert.equal(queue.size,0,'idle page should stop drawing')
  }
  const find=selector=>d.querySelector(selector)
  const all=selector=>[...d.querySelectorAll(selector)]
  const go=top=>{w.scrollTo({top});finish()}
  const wheel=(deltaY,dt=16,other={},target='.panorama')=>{
    const e=new w.WheelEvent('wheel',{deltaY,bubbles:true,cancelable:true,...other})
    Object.defineProperty(e,'timeStamp',{value:stamp+=dt})
    find(target)?.dispatchEvent(e)
    return e.defaultPrevented
  }
  const key=(selector,key)=>{
    const e=new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true})
    find(selector)?.dispatchEvent(e)
    return e.defaultPrevented
  }
  const input=(selector,n)=>{
    const el=find(selector)
    el.value=String(n)
    el.dispatchEvent(new w.Event('input',{bubbles:true}))
  }
  const click=selector=>find(selector)?.click()
  const show=ratio=>observers.forEach(observer=>observer.notify(ratio))
  setup?.(w)
  w.eval(source)
  await new Promise(resolve=>setImmediate(resolve))
  finish()
  return {w,d,find,all,click,input,key,go,tick,finish,wheel,show}
}

test('正式首页可从静态 HTML 阅读，忽略评审地址，只有真实账户入口',async t=>{
  const {find,w,d,all}=await home(t)
  assert.equal(find('h1')?.textContent.trim(),'高速连接，畅用 AI。')
  assert.equal(find('.login')?.getAttribute('href'),'/account/')
  assert.equal(find('.login').textContent.trim(),'登录')
  assert.equal(w.scrollY,0)
  assert.equal(find('#dock,[onclick],[oninput],script:not([src]),a[href*="/ops"]'),null)
  assert.doesNotMatch(d.body.textContent,/评审工具|原型|登录演示|模拟账号|运营工作台/)
  for (const el of all('[href],[src]')) {
    const path=el.getAttribute('href')??el.getAttribute('src')
    assert.equal(new URL(path,w.location.href).origin,w.location.origin)
  }
  assert.equal(all('video').length,0)
  assert.equal(find('[data-demo=youtube]')?.getAttribute('aria-pressed'),'true')
})

test('真实月价、容量和账户状态驱动选择，登录链接只带套餐代号',async t=>{
  const user={id:'11',email:'test@example.org',role:'admin'}
  const {find,all,click,input,d}=await home(t,{data:{'/api/session':{user}}})
  assert.equal(find('.login')?.textContent.trim(),'用户中心')
  assert.doesNotMatch(d.body.textContent,/test@example|运营/)
  assert.equal(all('.offers button').length,3)
  assert.match(find('.offers button[aria-pressed=true]').textContent,/240\s*GB.*¥52\.3/)
  assert.equal(find('.pick .primary').getAttribute('href'),'/account/?plan=plus')
  click('.offers button:last-child')
  assert.equal(find('#capacity').value,'2')
  assert.equal(find('.pick .primary').getAttribute('href'),'/account/?plan=max')
  input('#capacity',0)
  assert.match(find('#capacity').getAttribute('aria-valuetext'),/110 GB.*31\.9/)
  assert.equal(find('.pick .primary').getAttribute('href'),'/account/?plan=light')
  assert.equal(find('#subscribe-text').textContent,'申请 110 GB')
})

test('下架后不再出现旧档位，单档不显示滑块',async t=>{
  const {find,all}=await home(t,{data:{'/api/plans':{plans:[plans[2]]}}})
  assert.equal(all('.offers button').length,1)
  assert.equal(find('.pick .primary').getAttribute('href'),'/account/?plan=max')
  assert.equal(find('#capacity'),null)
})

test('价格或应用接口失败时不造数，允许重试，保留登录和章节导航',async t=>{
  const data={'/api/plans':null,'/api/info':null}
  const {find,all,click,w,finish}=await home(t,{data})
  assert.match(find('.home-plans')?.textContent??'',/重试/)
  assert.equal(find('[href*="?plan="]'),null)
  assert.equal(all('.app-tile small').length,5)
  assert(all('.app-tile small').every(el=>el.textContent==='待实测'))
  click('.hero-button');finish()
  assert.equal(w.scrollY,4*h)
  data['/api/plans']={plans:[plans[0],plans[2]]}
  click('.home-plans button')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(all('.offers button').length,2)
  assert.equal(find('#capacity').max,'1')
  assert.equal(find('.scale i:last-of-type').style.left,'100%')
})

test('分流、网络可达、缺范围、旧观察分别展示，弹窗保留上下文',async t=>{
  const {find,all,click,w,go,wheel}=await home(t)
  go(edge)
  assert.deepEqual(all('.app-tile small').map(el=>el.textContent),
    ['已验证分流','网络可达','待实测','待实测','待实测'])
  click('.app-tile')
  assert.match(find('dialog[open]')?.textContent??'',/仅核验网页出口/)
  assert.match(find('dialog[open]').textContent,/北京时间/)
  assert(!wheel(-500))
  click('dialog .x-btn')
  assert.equal(w.scrollY,edge)
  click('#explore-apps .segments button:nth-child(2)')
  assert.match(find('#app-spot').textContent,/Codex.*Antigravity/s)
  click('#explore-apps .r-link')
  assert.match(find('dialog[open]').textContent,/Google/)
  assert.match(find('dialog[open]').textContent,/YouTube/)
  click('dialog .x-btn')
  click('.speed-scene .r-link')
  assert.match(find('dialog[open]').textContent,/维护中/)
  assert.match(find('dialog[open]').textContent,/备用.*未知/s)
  assert.doesNotMatch(find('dialog[open]').textContent,/正常|旧检查结果/)
})

test('接口内容以文字显示，设备页按当前选项展示分步接入说明',async t=>{
  const line={...info.lines[0],detail:'检测样本 <img src=x onerror=alert(1)>'}
  const {find,click}=await home(t,{data:{'/api/info':{...info,lines:[line]}}})
  click('.speed-scene .r-link')
  assert.match(find('dialog[open]')?.textContent??'',/检测样本 <img/)
  assert.equal(find('dialog [onerror]'),null)
  click('dialog .x-btn')
  click('#explore-devices .segments button:last-child')
  assert.match(find('#client-guide').textContent,/Android/)
  assert.match(find('#client-guide').textContent,/v2rayNG/)
  assert(find('.hardware').classList.contains('handheld'))
  click('#client-guide .r-link')
  assert.match(find('dialog[open]').textContent,/Android.*安装.*导入.*连接/s)
  assert.equal(find('dialog a').getAttribute('href'),'/account/?view=subscription')
  assert.equal(find('dialog a[href*="view=guide"]')?.getAttribute('href'),'/account/?view=guide&device=Android')
})

test('第一次独立滚动锁在速度页，惯性与长按不跳页，可即时反向',async t=>{
  const {w,wheel,tick,finish,key,find,go}=await home(t)
  assert(!wheel(100,1,{ctrlKey:true}))
  assert(!wheel(100,1,{deltaX:400}))
  assert(wheel(850))
  tick(200)
  assert(wheel(120,200))
  assert.equal(w.scrollY,h)
  finish()
  assert.equal(find('.to-apps').hidden,false)
  assert(wheel(800,500))
  tick(310)
  assert.equal(find('.to-apps').hidden,true)
  const y=el=>Number(find(el).style.transform.match(/translate3d\(0,(-?[.0-9]+)px/)[1])
  const prev=y('.speed-scene')
  assert(prev<-220&&prev>-650)
  assert.ok(Math.abs(y('.ecosystem')-prev-h)<.01)
  assert(wheel(-100,25));tick()
  assert(Math.abs(y('.speed-scene')-prev)<42)
  finish()
  assert.equal(w.scrollY,h)
  assert(key('.nav-peek','PageDown'));finish()
  assert.equal(w.scrollY,edge)
  assert(!wheel(120,300));go(edge+155)
  assert(find('.mast').classList.contains('crossing'))
  assert(!wheel(-90,210));go(edge+65);go(edge-5)
  assert.equal(w.scrollY,edge)
  assert(!key('#capacity','ArrowUp'))
  assert(!key('.nav-peek',' '))
  assert(key('.nav-peek','ArrowUp'));finish()
  assert.equal(w.scrollY,h)
})

test('回滚最后 166 px 在长帧和不同刷新率下连续，主动反向接手',async t=>{
  const {w,wheel,go,tick,finish,find}=await home(t)
  for (const hz of [30,60,120,144]) for (const amount of [-166,-170,-1680]) {
    go(edge+166)
    assert(wheel(amount,450))
    assert.equal(w.scrollY,edge+166)
    const samples=[166]
    for(let n=0;n<hz*.8;n++){
      tick(1000/hz)
      if(n===2)assert(wheel(-82,30))
      if(n===3)assert(wheel(-1,16))
      if(n===4)assert(wheel(1,10))
      const offset=w.scrollY-edge
      assert(offset>=-.01&&offset<=samples.at(-1)+.01)
      samples.push(offset)
    }
    assert.equal(samples.at(-1),0)
    const moves=samples.slice(1).map((point,i)=>samples[i]-point)
    assert(moves.filter(m=>m>.01).length>hz*.15)
    assert(Math.max(...moves)<940/hz)
    assert(!find('.mast').classList.contains('crossing'))
  }
  for(const delay of [80,459,1000]){
    go(edge+166);assert(wheel(-331,500));tick()
    for(const ms of [delay,16,16,delay,16,16,delay]){
      const before=w.scrollY
      tick(ms)
      assert(before-w.scrollY>=-.01&&before-w.scrollY<24)
    }
    assert(w.scrollY>edge);finish();assert.equal(w.scrollY,edge)
  }
  go(edge+166);assert(wheel(-190,300));tick();tick(90)
  const mid=w.scrollY
  assert(mid<edge+166&&mid>edge)
  assert(!wheel(82,30))
  go(mid+82)
  assert.equal(w.scrollY,mid+82)
})

test('手机触控翻页、折叠导航与键盘收起，菜单打开不拦滚动',async t=>{
  const {w,find,key,click,finish,wheel}=await home(t)
  const touch=(type,y)=>{
    const e=new w.Event(type,{bubbles:true,cancelable:true})
    Object.defineProperty(e,'touches',{value:[{clientX:150,clientY:y}]})
    find('.panorama')?.dispatchEvent(e)
  }
  touch('touchstart',350);touch('touchmove',150);touch('touchmove',80);touch('touchend',80);finish()
  assert.equal(w.scrollY,h)
  find('.hamb').style.display='grid'
  click('.nav-peek')
  assert.equal(find('.hamb').getAttribute('aria-expanded'),'true')
  assert(!wheel(160,200,{},'#public-links button'))
  key('#public-links button','Escape')
  assert.equal(find('.hamb').getAttribute('aria-expanded'),'false')
  assert.equal(find('.nav-peek').getAttribute('aria-expanded'),'false')
  assert.equal(w.document.activeElement,find('.nav-peek'))
  click('.back-top');finish()
  assert.equal(w.scrollY,0)
})

test('减弱动态与小窗采用自然滚动，两组内容都可聚焦',async t=>{
  for(const opt of [{reduced:true},{viewport:480}]){
    const {find,wheel}=await home(t,opt)
    assert.ok(find('.story.static'))
    assert(!wheel(160))
    for(const selector of ['.opening','.velocity','.speed-scene','.ecosystem']){
      assert(!find(selector).inert)
      assert(!find(selector).style.transform)
    }
  }
})

test('冷启动直达套餐，高清图片和影片都未返回时仍有同帧极光封面',async t=>{
  const {w,find,click,show,tick}=await home(t)
  const sheet=w.document.createElement('style')
  sheet.textContent=buildSync({entryPoints:['web/home/style.css'],external:['/assets/*'],bundle:true,write:false,minify:true}).outputFiles[0].text
  w.document.head.append(sheet)
  const film=find('.cinema'),poster=find('.cinema img')
  const background=()=>w.getComputedStyle(film).backgroundImage
  assert.equal(find('video'),null)
  click('.hero-button')
  const cover=background().match(/data:image\/webp;base64,([\w+/=]+)/)
  assert.ok(cover,'套餐首帧不可依赖额外网络请求')
  const data=Buffer.from(cover[1],'base64')
  assert.ok(data.length<16*1024,'内嵌极光首帧应控制在 16 KiB 内')
  const {width,height}=await sharp(data).metadata()
  assert.equal(width*9,height*16)
  // 8x4 RGB average colours sampled from the first decoded frame of
  // aurora-1080.mp4. The separate static fallback has different mountain peaks.
  const original=Buffer.from('FYSEGIGMG3aKGmSGEjteBRY1Aw4kAQkcE1JXGWlqF4aDK8G9JKenMW+HGTZZFSlJGyc7IjFIGyhIIzpYK0tfNlFiIjxOJT5NDzNEEzhMEEBTGnN7GHJ3I15vFDZRFDFL','base64')
  const small=await sharp(data).resize(8,4,{fit:'fill'}).raw().toBuffer()
  const error=small.reduce((sum,x,i)=>sum+Math.abs(x-original[i]),0)/small.length
  assert.ok(error<9,'微缩封面与影片实帧颜色不一致，像素均差 '+error)
  assert.ok(width>=512)
  show(1);tick(0);tick(1100)
  assert.equal(find('video.on-air'),null)
  assert.equal(w.getComputedStyle(poster).opacity,'0')
  assert.equal(poster.getAttribute('src'),null,'正常播放不应额外下载不同场景的备用图')
  assert.equal(background().includes(cover[1]),true)
})

// Separate a playable media element from a frame actually submitted to the
// compositor. The decoder can initially return opaque black for a valid size.
function decoder(w,{callbacks=true}={}){
  const queue=new Map()
  let id=0,reads=0,black=false
  const media=w.HTMLVideoElement.prototype
  media.play=function(){return Promise.resolve()}
  if(callbacks){
    media.requestVideoFrameCallback=function(fn){queue.set(++id,{el:this,fn});return id}
    media.cancelVideoFrameCallback=key=>queue.delete(key)
  }
  w.HTMLCanvasElement.prototype.getContext=function(type){
    if(type!=='2d'||this.isConnected)return null
    return {clearRect(){},drawImage(){},getImageData(x,y,width,height){
      assert.ok(width*height<=256,'只在交接时抽样少量像素')
      reads++
      const data=new Uint8ClampedArray(4*width*height)
      for(let i=0;i<data.length;i+=4){data[i+1]=black?0:140;data[i+3]=255}
      return {data}
    }}
  }
  return {
    ready(el,height=1080){
      Object.defineProperties(el,{readyState:{value:4},videoWidth:{value:height*16/9},videoHeight:{value:height}})
      el.dispatchEvent(new w.Event('canplay'))
    },
    paint(el,dark=false){
      black=dark
      for(const [key,entry] of [...queue]){
        if(entry.el!==el)continue
        queue.delete(key)
        entry.fn(w.performance.now(),{mediaTime:el.currentTime,width:el.videoWidth,height:el.videoHeight})
      }
    },
    get reads(){return reads}
  }
}

test('可播放与黑色首帧都不遮盖极光，首个有内容的帧才交接且不逐帧读回',async t=>{
  const {w,find,show,tick,click}=await home(t)
  const frames=decoder(w)
  show(1);tick(0)
  const video=find('video')
  frames.ready(video);tick(16)
  assert.equal(find('.on-air'),null,'canplay 不能证实画面已经呈现')
  assert.doesNotMatch(find('.source-size').textContent,/1080/)
  frames.paint(video,true);tick(45)
  assert.equal(find('.on-air'),null,'黑帧不得移除封面')
  frames.paint(video);tick(45)
  assert.equal(find('video.on-air'),video)
  assert.equal(find('.source-size').textContent,'1920 × 1080')
  const verified=frames.reads
  assert.ok(verified>0)
  for(let i=0;i<20;i++){video.currentTime+=.016;frames.paint(video);tick(16)}
  assert.equal(frames.reads,verified)
  click('[data-demo=restart]')
  assert.equal(find('video.on-air'),null,'重播寻址中不可闪回末帧')
  frames.paint(video);tick(0)
  assert.equal(find('video.on-air'),video)
})

test('暂停换档时旧帧留到新帧可见，解码错误和迟到回调不会盖住封面',async t=>{
  const {w,find,show,tick,click}=await home(t)
  const frames=decoder(w)
  show(1);tick(0);tick(1100);click('.mini-toggle')
  const hd=find('video[src$="1080.mp4"]')
  frames.ready(hd);frames.paint(hd)
  assert.equal(find('video.on-air'),hd)
  click('[data-demo=quality]');click('[data-level="2160"]')
  const uhd=find('video[src$="2160.mp4"]')
  frames.ready(uhd);frames.paint(uhd,true)
  assert.equal(find('video.on-air'),hd)
  assert.equal(find('.source-size').textContent,'1920 × 1080')
  assert.doesNotMatch(find('.chapter-note').textContent,/4K/)
  uhd.dispatchEvent(new w.Event('error'));frames.paint(uhd)
  assert.equal(find('video.on-air'),hd)
  hd.dispatchEvent(new w.Event('error'))
  assert.equal(find('video.on-air'),null)
  assert.doesNotMatch(find('.source-size').textContent,/1080|2160/)
  const sd=find('video[src$="720.mp4"]')
  frames.ready(sd);frames.paint(sd)
  assert.equal(find('video.on-air'),sd)
  assert.equal(find('.reel-progress').value,'11')
  assert.equal(find('.mini-toggle').getAttribute('aria-label'),'播放演示')
})

test('无帧回调时仍拦截初始黑屏，离屏停止采样，返回后可恢复',async t=>{
  const {w,find,show,tick}=await home(t)
  const frames=decoder(w,{callbacks:false})
  show(1);tick(0)
  const video=find('video')
  frames.paint(video,true);frames.ready(video);tick(16)
  assert.equal(find('video.on-air'),null)
  const reads=frames.reads
  show(0);tick(3000)
  assert.equal(frames.reads,reads)
  show(1);frames.paint(video);tick(0);tick(150)
  assert.equal(find('video.on-air'),video)
})

test('连续黑帧逐步降低读回频率，恢复后重新显示视频',async t=>{
  const {w,find,show,tick}=await home(t)
  const frames=decoder(w)
  show(1);tick(0)
  const hd=find('video')
  frames.ready(hd)
  for(let i=0;i<100;i++){
    hd.currentTime+=.016;frames.paint(hd,true);tick(16)
  }
  assert.equal(find('video.on-air'),null)
  assert.ok(frames.reads>0&&frames.reads<=8,'1.6 秒内读回了 '+frames.reads+' 次')
  for(let i=0;i<50;i++){
    hd.currentTime+=.016;frames.paint(hd);tick(16)
  }
  assert.equal(find('video.on-air'),hd)
})

test('弱网首帧等待期间不反复寻址，重播则撤销旧目标并重新验帧',async t=>{
  const {w,find,show,tick,click}=await home(t)
  const frames=decoder(w)
  show(1);tick(0);tick(700)
  const hd=find('video')
  frames.ready(hd);tick(0)
  assert.equal(hd.currentTime,.7)
  tick(700)
  assert.equal(hd.currentTime,.7,'不能以每帧更新的目标打断首次解码')
  click('[data-demo=restart]')
  assert.equal(hd.currentTime,0)
  assert.equal(find('video.on-air'),null)
  frames.paint(hd);tick(0)
  assert.equal(find('video.on-air'),hd)
  tick(800)
  assert.equal(find('video.on-air'),null,'弱网停顿后重新寻址须先回到极光封面')
  frames.paint(hd,true);tick(50)
  assert.equal(find('video.on-air'),null)
  frames.paint(hd);tick(50)
  assert.equal(find('video.on-air'),hd)
})

test('23 秒自动回环显示封面直到下一轮首帧，不重建视频或重复拉取轨道',async t=>{
  const {w,find,all,show,tick}=await home(t)
  const frames=decoder(w)
  show(1);tick(0)
  const hd=find('video')
  frames.ready(hd);frames.paint(hd);tick(0)
  hd.currentTime=3.3;tick(3300)
  const uhd=find('video[src$="2160.mp4"]')
  frames.ready(uhd,2160);tick(0)
  assert.equal(find('video.on-air'),hd)
  frames.paint(uhd);tick(0)
  assert.equal(find('video.on-air'),uhd)
  tick(5000);tick(14750)
  assert.equal(find('.reel-tab[aria-pressed=true]').dataset.demo,'youtube')
  assert.equal(find('video.on-air'),null)
  frames.paint(hd);tick(45)
  assert.equal(find('video.on-air'),hd)
  assert.equal(all('video').length,2)
})

test('进入视口才加载媒体，23 秒闭环，长帧保留超出的时间',async t=>{
  const {find,all,show,tick,w,d}=await home(t)
  const scene=()=>find('.reel-tab[aria-pressed=true]')?.dataset.demo
  const time=()=>+find('.reel-progress').value
  assert.equal(all('video').length,0)
  show(.8);tick(0);tick(320)
  assert.equal(find('video')?.getAttribute('src'),'/assets/aurora-1080.mp4')
  tick(1800);assert(!find('.quality-list').hidden)
  tick(1400);assert.equal(find('.cinema-buttons b').textContent,'4K')
  tick(4800);assert.equal(scene(),'chatgpt')
  tick(360);assert.equal(find('.tool-chatgpt').dataset.state,'landing')
  tick(900);assert.equal(find('.tool-chatgpt').dataset.state,'typing')
  tick(1650);assert.equal(find('.tool-chatgpt .typed-title').textContent,'我们来构建什么？')
  assert.equal(find('.tool-chatgpt').dataset.state,'ready')
  assert.equal(find('.tool-view :is(input,textarea,[contenteditable])'),null)
  tick(2100);assert.equal(scene(),'claude')
  tick(5100);assert.equal(scene(),'antigravity')
  tick(6100);assert.equal(scene(),'youtube')
  assert.equal(time(),15)
  show(0);tick(50000);assert.equal(time(),15)
  show(1);tick(0);tick(500);assert.equal(time(),20)
  Object.defineProperty(d,'hidden',{value:true,configurable:true})
  d.dispatchEvent(new w.Event('visibilitychange'))
  tick(10000);assert.equal(time(),20)
})

test('手动暂停跨标签、画质、拖动、放大、Esc 和离屏保持',async t=>{
  const {find,click,key,input,tick,show}=await home(t)
  show(1);tick(0);tick(1100)
  click('.mini-toggle')
  assert.equal(find('.mini-toggle')?.getAttribute('aria-label'),'播放演示')
  for(const key of ['chatgpt','claude','antigravity']){
    click('[data-demo='+key+']');tick(5000)
    assert.equal(find('.tool-'+key).dataset.state,'ready')
    assert.equal(find('.reel-tab[aria-pressed=true]').dataset.demo,key)
  }
  input('.reel-progress',45)
  click('[data-demo=quality]');click('[data-level="720"]')
  assert.equal(find('.cinema-buttons b').textContent,'720p')
  click('[data-demo=zoom]');tick(30000)
  assert(find('.cinema-modal')?.open)
  key('[data-demo=zoom]','Escape');show(0);show(1);tick(60000)
  assert.equal(find('.cinema-modal'),null)
  assert.equal(find('.reel-progress').value,'45')
  click('[data-demo=restart]');tick(0);tick(8900)
  assert.equal(find('.reel-tab[aria-pressed=true]').dataset.demo,'chatgpt')
})

test('缺少可见性观察器时仍按视野启停影片',async t=>{
  const {w,find,tick}=await home(t,{noObserver:true})
  assert.equal(find('video'),null)
  w.scrollTo({top:4*h});tick();tick(1200)
  assert.equal(find('video')?.getAttribute('src'),'/assets/aurora-1080.mp4')
  const time=find('.reel-progress').value
  w.scrollTo({top:0});tick(5000)
  assert.equal(find('.reel-progress').value,time)
})

test('解码失败后不虚报画质，保留封面、后续工作区和购买操作',async t=>{
  const {w,find,show,tick}=await home(t)
  mountStyles(w,'showcase')
  show(1);tick(0);tick(3700)
  const video=find('video[src$="2160.mp4"]')
  assert.ok(video)
  video.dispatchEvent(new w.Event('error'))
  tick(25)
  for(const level of [1080,720]){
    const lower=find('video[src$="'+level+'.mp4"]')
    assert.ok(lower,'应先尝试更低码率，再启用画布或封面')
    lower.dispatchEvent(new w.Event('error'))
    tick(25)
  }
  await new Promise(resolve=>setImmediate(resolve))
  tick(12);tick(12)
  assert.equal(find('.source-size').textContent,'静态封面')
  assert.doesNotMatch(find('.chapter-note').textContent,/4K/)
  const poster=find('.cinema img')
  assert.equal(poster.getAttribute('src'),'/assets/aurora.webp')
  poster.dispatchEvent(new w.Event('error'))
  assert.equal(w.getComputedStyle(poster).opacity,'0')
  Object.defineProperty(poster,'naturalWidth',{value:1280})
  poster.dispatchEvent(new w.Event('load'))
  assert.equal(w.getComputedStyle(poster).opacity,'1')
  tick(5000)
  assert.equal(find('.reel-tab[aria-pressed=true]').dataset.demo,'chatgpt')
  assert.equal(find('.pick .primary').getAttribute('href'),'/account/?plan=plus')
})

test('暂停时切画质即时刷新实际解码尺寸及说明，保持时间不动',async t=>{
  const {w,find,show,tick,click}=await home(t)
  show(1);tick(0);tick(1600);click('.mini-toggle')
  click('[data-demo=quality]');click('[data-level="720"]')
  const media=find('video[src$="720.mp4"]')
  assert.ok(media)
  Object.defineProperties(media,{readyState:{value:4},videoWidth:{value:1280},videoHeight:{value:720}})
  media.dispatchEvent(new w.Event('canplay'))
  assert.equal(find('.source-size').textContent,'1280 × 720')
  assert.match(find('.chapter-note').textContent,/720p/)
  tick(10000)
  assert.equal(find('.reel-progress').value,'16')
  assert.equal(find('.mini-toggle').getAttribute('aria-label'),'播放演示')
})

test('无在售套餐与最大可配置价格按真实数值显示，返回时不保留旧档位',async t=>{
  const expensive={...plans[0],name:'<em>超大档位</em>',gb:100000,priceFen:99999999}
  const data={'/api/plans':{plans:[expensive]}}
  const {w,find,click}=await home(t,{data})
  assert.match(find('.offers button').textContent,/100000 GB.*999999\.99/)
  click('.pick .sub-link')
  assert.match(find('dialog').textContent,/<em>超大档位<\/em>/)
  assert.match(find('dialog').textContent,/不会扣款/)
  assert.equal(find('dialog em'),null)
  data['/api/plans']={plans:[]}
  w.dispatchEvent(new w.PageTransitionEvent('pageshow',{persisted:true}))
  await new Promise(resolve=>setImmediate(resolve))
  assert.match(find('.home-plans').textContent,/暂无在售套餐/)
  assert.equal(find('[href*="?plan="]'),null)
})

test('翻页按钮等目标解除 inert 后交还焦点，打断时不抢焦点',async t=>{
  const {d,find,click,finish,wheel,tick}=await home(t,{setup(w){
    // jsdom accepts focus inside inert subtrees; real user agents ignore it.
    const focus=w.HTMLElement.prototype.focus
    w.HTMLElement.prototype.focus=function(options){
      for(let el=this;el;el=el.parentElement) if(el.inert) return
      focus.call(this,options)
    }
  }})
  click('.swoop');finish()
  assert.equal(d.activeElement,find('.speed-scene h2'))
  click('.to-apps');finish()
  assert.equal(d.activeElement,find('#app-line'))
  click('.back-top');finish()
  assert.equal(d.activeElement,find('h1'))
  click('.swoop');tick(160);wheel(-300);finish()
  assert.notEqual(d.activeElement,find('.speed-scene h2'))
})

test('合成动画两幕始终相距一屏，收尾和反向都释放上一组动画',async t=>{
  const effects=[]
  const {w,go,find,tick,finish}=await home(t,{setup(win){
    Object.defineProperty(win.document,'timeline',{value:{}})
    win.HTMLElement.prototype.animate=function(frames){
      const effect={node:this,frames,done:false,cancel(){this.done=true}}
      effects.push(effect)
      return effect
    }
  }})
  go(h)
  const live=()=>effects.filter(item=>!item.done)
  assert.equal(live().length,0)
  w.scrollTo({top:edge});tick();tick(150)
  const offset=style=>Number(style.transform.match(/translate3d\(0,(-?[0-9.]+)px/)[1])
  const [speed,apps]=live()
  assert.equal(speed.node,find('.speed-scene'))
  assert.equal(apps.node,find('.ecosystem'))
  assert.equal(speed.startTime,apps.startTime)
  assert.equal(apps.frames.length,speed.frames.length)
  for (const [i,frame] of speed.frames.entries()) {
    assert(Math.abs(offset(apps.frames[i])-offset(frame)-h)<.01)
    if(i>0) assert(offset(frame)<offset(speed.frames[i-1]))
  }
  w.scrollTo({top:h});tick()
  assert(speed.done&&apps.done)
  finish()
  assert.equal(live().length,0)
})

test('所有场景图标、渐变及图片均能在本站解析，纸燕保留透明边缘',async t=>{
  const {all,click}=await home(t)
  const raw=readFileSync('web/assets/glyphs.svg','utf8')
  const {window}=new JSDOM(raw,{contentType:'image/svg+xml'})
  t.after(()=>window.close())
  const xml=window.document
  assert.equal(xml.querySelector('script,foreignObject,[onload],[onclick]'),null)
  for(const [,id] of raw.matchAll(/url\(#([^)]+)\)/g)) assert.ok(xml.getElementById(id),id)
  click('#explore-apps .r-link')
  for (const use of all('use')) {
    const [path,id]=use.getAttribute('href').split('#')
    assert.equal(path,'/assets/glyphs.svg')
    assert.ok(xml.getElementById(id),id)
  }
  const images=new Set()
  for (const image of all('img')) {
    images.add(image.getAttribute('src')||image.dataset.fallback)
    for(const source of (image.getAttribute('srcset')||image.dataset.fallbackSet||'').split(',')) {
      if(source) images.add(source.trim().split(' ')[0])
    }
  }
  for(const url of images){
    const metadata=await sharp('web'+url).metadata()
    assert(metadata.width>0 && metadata.height>0)
    if(/cobalt|mist/.test(url)) assert(metadata.hasAlpha && metadata.width===metadata.height)
  }
})

test('粒子圈平滑追随指针，反向不跳动，离开后回拢并停止绘制',async t=>{
  const strokes=[]
  let start=[],frames=0
  const drawing={
    setTransform(){},beginPath(){},stroke(){},
    clearRect(){strokes.length=0;frames++},
    moveTo(x,y){start=[x,y]},
    lineTo(x,y){if(this.globalAlpha>.15) strokes.push([(start[0]+x)/2,(start[1]+y)/2])}
  }
  const {find,tick,w,go}=await home(t,{setup(win){
    win.HTMLCanvasElement.prototype.getContext=function(){return this.matches('.stream-field')?drawing:null}
    win.HTMLCanvasElement.prototype.getBoundingClientRect=()=>({left:0,top:0,width:1774,height:h})
  }})
  go(edge)
  const advance=n=>{while(n-->0)tick()}
  const point=x=>{
    const event=new w.Event('pointermove')
    Object.assign(event,{clientX:x,clientY:h/2,pointerType:'mouse',isPrimary:true})
    find('.ecosystem').dispatchEvent(event)
  }
  const mean=()=>strokes.reduce((sum,[x])=>sum+x,0)/strokes.length
  const centre=mean()
  assert(strokes.length>25&&strokes.flat().every(Number.isFinite))
  assert(Math.abs(centre-887)<80)
  point(1300);tick()
  assert(Math.abs(mean()-centre)<60)
  advance(36)
  const right=mean()
  assert(right>centre+110)
  point(500);tick()
  assert(Math.abs(mean()-right)<50)
  advance(94)
  assert(mean()<centre-140)
  find('.ecosystem').dispatchEvent(new w.Event('pointerleave'))
  tick()
  assert(mean()<centre-110)
  advance(330)
  assert(Math.abs(mean()-centre)<65)
  const settled=frames
  advance(100)
  assert.equal(frames,settled)
})

function mountStyles(w,name) {
  const sheet=w.document.createElement('style')
  sheet.textContent=readFileSync('web/home/'+name+'.css','utf8')
  w.document.head.append(sheet)
  return sheet
}

test('首页与导航直达套餐，视野观察器尚未回调时首帧也完整显示',async t=>{
  for(const trigger of ['.hero-button','#public-links [data-chapter=price]']){
    const {w,find,click}=await home(t,{setup(w){
      // A native smooth scroll does not reach its destination on this frame.
      const scroll=w.scrollTo
      w.scrollTo=options=>{ if(options.behavior!=='smooth')scroll(options) }
      w.IntersectionObserver=class extends w.IntersectionObserver {
        observe(el){ if(!el.matches('.reveal'))super.observe(el) }
      }
    }})
    mountStyles(w,'story')
    assert.equal(+w.getComputedStyle(find('.device-copy')).opacity,.08)
    click(trigger)
    assert.equal(w.scrollY,4*h)
    for(const selector of ['.price-copy','.reel']){
      const style=w.getComputedStyle(find(selector))
      assert.equal(+style.opacity,1)
      assert.ok(!style.transition||style.transition==='none')
    }
    assert.match(find('.price-copy').textContent,/每个月.*¥52\.30.*申请 240 GB/s)
    assert.equal(+w.getComputedStyle(find('.device-copy')).opacity,.08)
  }
})

// jsdom has no layout. Resolve the app scene's relative units before CSSOM
// parsing, and apply only the container and height rules for this viewport.
function appStyles(w){
  const style=mountStyles(w,'story'),source=style.textContent
  return (width,height)=>{
    style.textContent=source
      .replace(/([\d.]+)(cqw|svh)/g,(_,v,unit)=>v*(unit==='cqw'?width:height)/100+'px')
      .replace(/min\(([\d.]+)px,\s*([\d.]+)px\)/g,(_,a,b)=>Math.min(a,b)+'px')
      .replace(/clamp\(([\d.]+)px,\s*([\d.]+)px,\s*([\d.]+)px\)/g,(_,a,b,c)=>Math.max(a,Math.min(b,c))+'px')
    const matching=rule=>{
      if(!rule.containerName&&!rule.media)return [rule.cssText]
      const match=rule.conditionText.match(/(min|max)-(width|height):\s*(\d+)px/)
      if(!match)return []
      const actual=match[2]==='width'?width:height
      if(match[1]==='max'?actual>+match[3]:actual<+match[3])return []
      return [...rule.cssRules].flatMap(matching)
    }
    style.textContent=[...style.sheet.cssRules].flatMap(matching).join('\n')
  }
}

function appSize(style,axis){
  return style[axis].replace(/var\((--[\w-]+)\)/g,(_,name)=>style.getPropertyValue(name))
}

test('五项 AI 应用在平板和手机上有足够空间排成三加二',async t=>{
  const {w,find,all}=await home(t)
  const apply=appStyles(w)
  for(const width of [320,390,600,720,760]){
    apply(width,700)
    const box=w.getComputedStyle(find('#app-spot'))
    const cards=all('.app-tile').map(el=>w.getComputedStyle(el))
    const available=Math.min(width-(width<=366?32:width<=480?38:44),parseFloat(box.maxWidth))
    const units=s=>s.endsWith('cqw')?parseFloat(s)*width/100:s.endsWith('%')?parseFloat(s)*available/100:parseFloat(s)||0
    const gap=units(box.columnGap==='normal'?box.gap.split(' ').at(-1):box.columnGap)
    const cell=card=>Math.max(units(card.flexBasis),units(card.minWidth))
    const needed=n=>cards.slice(0,n).reduce((sum,c)=>sum+cell(c),gap*(n-1))
    assert.equal(cards.length,5)
    assert(needed(3)<=available+.01,width+'px 宽时三项至少需要 '+needed(3)+'px，可用 '+available+'px')
    assert(needed(4)>available)
  }
})

test('应用图标在各断点都有明确的正方形边界，SVG 不会把底块撑高',async t=>{
  const {w,find}=await home(t)
  mountStyles(w,'base')
  const apply=appStyles(w)
  for(const [width,height] of [[720,700],[760,700],[320,568],[390,844],[600,900],[761,700],[1024,768],[1920,938]]){
    apply(width,height)
    const icon=w.getComputedStyle(find('.app-emblem'))
    const side=appSize(icon,'width')
    assert.ok(parseFloat(side)>0, width+'px 下图标必须有明确宽度')
    assert.equal(appSize(icon,'height'),side,width+'px 下图标高度须与宽度一致')
    assert.equal(icon.flexShrink,'0')
    const mark=w.getComputedStyle(find('.app-emblem .mark'))
    assert.equal(mark.width,mark.height)
    assert.equal(mark.position,'absolute')
  }
})

test('720 和 760 宽、700 高时两行应用加查看全部按钮留有底部空间',async t=>{
  const {w,find}=await home(t)
  const apply=appStyles(w)
  const css=s=>w.getComputedStyle(find('.app-copy '+s))
  const px=parseFloat
  const line=s=>{
    const {fontSize,lineHeight}=css(s)
    return px(fontSize)*(lineHeight==='normal'?1.4:Number(lineHeight))
  }
  for(const width of [720,760]){
    apply(width,700)
    const tabs=css('.segments'),box=css('#app-spot'),icon=css('.app-emblem')
    const tabHeight=px(tabs.marginTop)+2*(px(tabs.paddingTop)+px(tabs.borderTopWidth))+px(css('.segments button').minHeight)
    const side=appSize(icon,'height')
    // Reserve even the SVG's intrinsic 150px if the block has no height.
    const row=(px(side)||150)+px(icon.marginBottom)+2*px(css('.app-tile').gap)+line('.app-tile strong')+line('.app-tile small')
    const grid=px(box.marginTop)+2*row+px(box.rowGap)+px(box.marginBottom)
    const content=2*line('h2')+tabHeight+grid+px(css('.r-link').minHeight)
    // Allow 80px each side even in the static, reduced-motion layout.
    assert.ok(content+160<=700,width+'px 宽时应用内容占 '+content+'px，需留出上下各 80px')
  }
})

test('省流量只自动加载 720p，可手动切到 4K，重播恢复省流量',async t=>{
  const {show,tick,click,find,all}=await home(t,{setup(w){
    Object.defineProperty(w.navigator,'connection',{value:{saveData:true}})
  }})
  show(1);tick(0);tick(1500);tick(700)
  assert.equal(find('.cinema-buttons b').textContent,'720p')
  assert.equal(find('.quality-list').hidden,true)
  tick(3000)
  assert.deepEqual(all('video').map(el=>el.getAttribute('src')),['/assets/aurora-720.mp4'])
  click('[data-demo=quality]');click('[data-level="2160"]')
  assert.ok(find('video[src$="2160.mp4"]'))
  assert.equal(find('.cinema-buttons b').textContent,'4K')
  click('[data-demo=restart]');tick(0);tick(4600)
  assert.equal(find('.cinema-buttons b').textContent,'720p')
  tick(5000)
  assert.equal(find('.reel-tab[aria-pressed=true]').dataset.demo,'chatgpt')
})

test('2160p 解码失败保留已就绪的 1080p，后者失败再降至 720p',async t=>{
  const {show,tick,find,click,w}=await home(t)
  show(1);tick(0);tick(1500);click('.mini-toggle')
  const hd=find('video[src$="1080.mp4"]')
  Object.defineProperties(hd,{readyState:{value:4},videoWidth:{value:1920},videoHeight:{value:1080}})
  hd.dispatchEvent(new w.Event('canplay'))
  assert.equal(find('video.on-air'),hd)
  click('[data-demo=quality]');click('[data-level="2160"]')
  find('video[src$="2160.mp4"]').dispatchEvent(new w.Event('error'))
  assert.equal(find('video.on-air'),hd)
  assert.equal(find('.source-size').textContent,'1920 × 1080')
  assert.equal(find('.cinema-buttons b').textContent,'1080p')
  assert.equal(find('video[src$="720.mp4"]'),null)
  hd.dispatchEvent(new w.Event('error'))
  const sd=find('video[src$="720.mp4"]')
  assert.ok(sd)
  Object.defineProperties(sd,{readyState:{value:4},videoWidth:{value:1280},videoHeight:{value:720}})
  sd.dispatchEvent(new w.Event('canplay'))
  assert.equal(find('video.on-air'),sd)
  assert.equal(find('.source-size').textContent,'1280 × 720')
  assert.equal(find('.mini-toggle').getAttribute('aria-label'),'播放演示')
})

test('手动暂停冻结打字和新对话光标，恢复播放后继续',async t=>{
  const {w,show,tick,click,input,find}=await home(t)
  mountStyles(w,'showcase')
  show(1);tick(0);tick(9500);click('.mini-toggle')
  const state=selector=>w.getComputedStyle(find(selector)).animationPlayState
  assert.equal(state('.typing .work-welcome i'),'paused')
  input('.reel-progress',120)
  assert.equal(state('.waiting .blank-line i'),'paused')
  click('[data-demo=zoom]')
  assert.equal(state('.waiting .blank-line i'),'paused')
  click('.mini-toggle')
  assert.equal(state('.waiting .blank-line i'),'running')
})

test('低矮横屏放大演示仍能聚焦、拖动和用方向键调整进度',async t=>{
  const {w,find,click,input,key}=await home(t,{viewport:360})
  const sheet=mountStyles(w,'showcase')
  // jsdom does not evaluate @media. The test frame is 740 × 360 landscape.
  sheet.textContent=[...sheet.sheet.cssRules].flatMap(rule=>{
    if(rule.constructor.name!=='CSSMediaRule')return [rule.cssText]
    const condition=rule.conditionText.match(/max-height:\s*(\d+)px/)
    if(!condition || 360>+condition[1] || rule.conditionText.includes('portrait'))return []
    return [...rule.cssRules].map(child=>child.cssText)
  }).join('\n')
  click('[data-demo=zoom]')
  const progress=find('.cinema-modal .reel-progress')
  assert.notEqual(w.getComputedStyle(progress).display,'none')
  progress.focus()
  assert.equal(w.document.activeElement,progress)
  assert(!key('.reel-progress','ArrowRight'))
  input('.reel-progress',145)
  assert.equal(find('[data-demo=claude]').getAttribute('aria-pressed'),'true')
})

test('从折叠导航打开线路状态，关闭弹窗后焦点回到可见小标',async t=>{
  const {go,click,find,d}=await home(t)
  go(h);click('.nav-peek')
  find('#public-links [data-open=status]').focus()
  click('#public-links [data-open=status]')
  assert(find('#details').open)
  assert(find('.head').inert)
  click('#details .x-btn')
  assert.equal(d.activeElement,find('.nav-peek'))
  assert.equal(find('.nav-peek').getAttribute('aria-expanded'),'false')
})
