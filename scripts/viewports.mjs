// Local read-only viewport review. This file and its fixture stay out of dist.
import {createServer} from 'node:http'
import {createReadStream} from 'node:fs'
import {stat} from 'node:fs/promises'
import {extname,join,resolve,sep} from 'node:path'

const root=resolve('dist/public')
const host='127.0.0.1:7481'
const mime={'.js':'text/javascript','.html':'text/html','.webp':'image/webp','.png':'image/png',
 '.svg':'image/svg+xml','.css':'text/css','.mp4':'video/mp4'}
const screen=`<!doctype html><html lang="zh"><meta charset=utf-8><title>轻羽云 · 适配检查</title>
<style>*{box-sizing:border-box}body{margin:0;background:#e4e9f2;font:14px system-ui;color:#162444}header{display:flex;gap:10px;padding:10px;align-items:center;background:white;justify-content:center;flex-wrap:wrap}select,button{font:inherit;color:inherit;padding:5px 12px;border-radius:8px;background:#f6f9ff;border:1px solid #c9d4e5}iframe{display:block;flex:none;border:0;box-shadow:0 5px 25px #36496724;background:white;margin:12px auto}main{overflow:auto}output{min-width:160px}</style>
<header><b>本机适配检查 · 示例账户</b>
<select aria-label="画幅"><option>720×700</option><option>760×700</option><option>390×844</option><option>320×640</option><option>844×390</option><option>1440×800</option><option>1280×720</option></select>
<button data-href="/">官网</button><button data-href="/account/">账户概览</button><button data-href="/account/?view=plans">账户套餐</button><button data-href="/ops/">运营中心</button><output></output></header>
<main><iframe title="轻羽云页面"></iframe></main>
<script>
const frame=document.querySelector('iframe'),sel=document.querySelector('select')
const sizes=()=>{const [w,h]=sel.value.split('×');frame.width=w;frame.height=h}
const slow=new URLSearchParams(location.search).has('slow')
if(slow)sel.value='1280×720'
sizes()
sel.onchange=()=>{sizes();frame.contentWindow.location.reload()}
for(const btn of document.querySelectorAll('button'))btn.onclick=()=>frame.src=btn.dataset.href
frame.src=slow?'/?slow=1':'/'
setInterval(()=>{
 const d=frame.contentDocument
 if(!d)return
 const app=d.querySelector('[data-open="apps"]')?.getBoundingClientRect()
 const width=d.documentElement.scrollWidth-frame.clientWidth
 const cinema=d.querySelector('.cinema')
 if(slow&&cinema){
  const visible=cinema.querySelector('video.on-air')
  const poster=frame.contentWindow.getComputedStyle(cinema).backgroundImage.startsWith('url(')
  document.querySelector('output').value=visible?'电影已就绪 '+visible.videoWidth+'×'+visible.videoHeight:poster?'视频延迟 5 秒 · 同帧封面':'准备中'
  return
 }
 document.querySelector('output').value='横向溢出 '+width+' px'+(app && app.top<frame.clientHeight && app.bottom>0?'　按钮下沿 '+Math.round(app.bottom)+' px':'')
},400)
</script></html>`

const api = {
 '/api/orders':{orders:[],nextCursor:''},'/api/tickets':{tickets:[],nextCursor:''},
 '/api/admin/orders':{orders:[],nextCursor:''},'/api/admin/tickets':{tickets:[],nextCursor:''},
 '/api/sessions':{sessions:[]},'/api/admin/audit':{events:[]},
 '/api/subscription':{status:'none',current:null,periods:[],expiresAt:0,usedBytes:null,syncedAt:0,canAccess:false}
}
let role='user'
const server=createServer(async(req,res)=>{
 try{
  if (req.method!=='GET'||req.headers.host!==host) {res.writeHead(403);res.end();return}
  const url=new URL(req.url,'http://'+host)
  let path=url.pathname
  res.setHeader('Cache-Control','no-store')
  if(path==='/review'){
   res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(screen);return
  }
  if(path.startsWith('/api/')){
   const isAdmin=role==='admin'||path.startsWith('/api/admin/')
   let data=api[path]
   if(path==='/api/session')data={user:{id:'fixture',email:'demo@example.test',role:isAdmin?'admin':'user'}}
   if(['/api/plans','/api/info','/api/admin/info','/api/admin/plans'].includes(path)){
    const r=await fetch('http://127.0.0.1:7480'+path.replace('/admin/','/'))
    data=await r.json()
   }
   res.writeHead(data?200:404,{'Content-Type':'application/json'})
   res.end(JSON.stringify(data||{}));return
  }
  if(path.endsWith('/'))path+='index.html'
  const file=join(root,path)
  const type=mime[extname(file)]
  if(!file.startsWith(root+sep)||!type)throw Error()
  const {size}=await stat(file)
  if(file.endsWith('.mp4') && req.headers.referer==='http://'+host+'/?slow=1'){
    await new Promise(resolve=>setTimeout(resolve,5000))
    if(res.destroyed)return
  }
  const requested=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||'')
  const start=Number(requested?.[1]||0),end=Math.min(Number(requested?.[2]||size-1),size-1)
  if(requested)res.setHeader('Content-Range',`bytes ${start}-${end}/${size}`)
  res.writeHead(requested?206:200,{'Content-Type':type,'Content-Length':end-start+1,'Accept-Ranges':'bytes'})
  if(path.endsWith('/index.html'))role=path==='/ops/index.html'?'admin':'user'
  createReadStream(file,{start,end}).on('error',()=>res.destroy()).pipe(res)
 }catch{res.writeHead(404);res.end()}
})
server.listen(7481,'127.0.0.1',()=>console.log('http://'+host+'/review'))
