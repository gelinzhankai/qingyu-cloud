// Native video keeps seeking byte-range based. Only load the WebGL fallback after a decode error.
export function filmPlayer(film,refresh){
 const canvas=film.querySelector('canvas'),label=film.querySelector('.source-size');
 const poster=film.querySelector('img');
 const tracks=new Map(),controller=new AbortController();
 let active=null,closed=false,renderer=null,drawn=-1,loading=false;
 let probe,lastTime=-1;
 function fallbackPoster(){
  // This independent scenic photo is only needed if both decoders fail.
  if(closed||poster.hasAttribute('src'))return;
  const update=()=>poster.classList.toggle('ready',poster.naturalWidth>0);
  poster.addEventListener('load',update,{signal:controller.signal});
  poster.addEventListener('error',update,{signal:controller.signal});
  poster.srcset=poster.dataset.fallbackSet;
  poster.src=poster.dataset.fallback
 }

 // canplay describes buffering, not presentation. Wait for the compositor
 // before checking the candidate, including after a seek or replay.
 function watchFrame(track){
  const el=track.el;
  if(!el.requestVideoFrameCallback||track.pending!=null||track.presented)return;
  const id=el.requestVideoFrameCallback(()=>{
   if(closed||track.failed||track.pending!==id)return;
   track.pending=null;track.presented=true;refresh()
  });
  track.pending=id
 }
 function resetFrame(track){
  if(track.pending!=null)track.el.cancelVideoFrameCallback?.(track.pending);
  track.pending=null;track.presented=false;track.retryAt=0;track.delay=40
 }
 // These local films are never black. Sample only during a handoff, never
 // on the continuous playback path. Older browsers use this test alone.
 function hasPicture(track){
  const el=track.el;
  if(el.requestVideoFrameCallback&&!track.presented){watchFrame(track);return false}
  const now=performance.now();
  if(track.running&&now<track.retryAt)return false;
  try{
   if(probe===undefined){
    const sample=document.createElement('canvas');
    sample.width=8;sample.height=4;
    probe=sample.getContext('2d',{willReadFrequently:true})
   }
   if(!probe)return true;
   probe.clearRect(0,0,8,4);
   probe.drawImage(el,0,0,8,4);
   if(probe.getImageData(0,0,8,4).data.some((value,i)=>i%4!==3&&value>32))return true
  }catch(error){
   // Privacy settings may forbid pixel reads even for same-origin media.
   if(error.name==='SecurityError'){probe=null;return true}
  }
  // A stuck decoder must not force a GPU readback on every new frame.
  track.retryAt=now+track.delay;track.delay=Math.min(640,track.delay*2);
  track.presented=false;watchFrame(track);return false
 }
 function stop(track){
  if(!track)return;
  if(!track.el.paused)track.el.pause();
  track.running=false
 }
 function hideActive(){
  if(!active)return;
  stop(active);active.el.classList.remove('on-air');active=null;
  label.textContent=''
 }
 function prepare(level){
  if(tracks.has(level))return tracks.get(level);
  const el=document.createElement('video');
  el.muted=true;el.defaultMuted=true;el.playsInline=true;el.preload='auto';
  el.setAttribute('playsinline','');el.setAttribute('aria-hidden','true');
  el.disablePictureInPicture=true;el.tabIndex=-1;
  const track={el,running:false,failed:false,level,lastSeek:null};
  resetFrame(track);
  tracks.set(level,track);
  function fail(){
    if(closed||track.failed)return;
    track.failed=true;stop(track);resetFrame(track);refresh()
  }
  el.addEventListener('error',fail,{signal:controller.signal});
  el.addEventListener('canplay',refresh,{signal:controller.signal});
  el.addEventListener('seeked',refresh,{signal:controller.signal});
  film.insertBefore(el,canvas);
  watchFrame(track);
  el.src='/assets/aurora-'+level+'.mp4';
  return track
 }
 function freeze(){for(const track of tracks.values())stop(track)}
 function source(level){
  const target=prepare(level);
  if(!target.failed)return target;
  const ready=track=>track&&!track.failed&&track.el.readyState>=2&&track.el.videoWidth>0;
  // A failed upgrade must not blank the track already on screen. Avoid
  // opening a higher bitrate to recover from a lower bitrate failure.
  if(ready(active)&&(!navigator.connection?.saveData||active.level<=level))return active;
  const lower=[1080,720].filter(height=>height<level);
  const buffered=lower.map(height=>tracks.get(height)).find(ready);
  if(buffered)return buffered;
  for(const height of lower){
    const candidate=prepare(height);
    if(!candidate.failed)return candidate
  }
  return null
 }
 function present(track,t,play,rewound){
  const el=track.el;
  const seeking=el.seeking,slip=Math.abs(el.currentTime-t);
  // Let a slow initial seek deliver its first frame before trying to catch up.
  const awaiting=play&&active!==track&&track.lastSeek!=null;
  if((rewound||!seeking&&!awaiting)&&slip>(play?.26:.045)&&track.lastSeek!==t){
    if(active===track)hideActive();
    track.lastSeek=t;
    resetFrame(track);watchFrame(track);
    try{el.currentTime=t}catch{}
  }
  if(play&&!track.running){
    track.running=true;
    const promise=el.play();
    promise?.catch(error=>{
     if(closed||error.name==='AbortError'||!track.running)return;
     track.running=false;track.failed=true;refresh()
    })
  }else if(!play)stop(track);
  if(el.readyState<2||el.seeking||!el.videoWidth||!el.videoHeight)return;
  if(active!==track&&hasPicture(track)){
    hideActive();
    active=track;
    track.lastSeek=null;
    el.classList.add('on-air');film.classList.remove('rendered');
    label.textContent=el.videoWidth+' × '+el.videoHeight
  }
 }
 function frame(t,level,play,warm){
  if(closed)return level;
  const rewound=t<lastTime;
  if(rewound){
   hideActive();
   for(const track of tracks.values())track.lastSeek=null
  }
  lastTime=t;
  const next=source(level);
  if(warm&&play&&next?.level===1080&&!navigator.connection?.saveData)prepare(2160);
  if(active?.failed)hideActive();
  if(!next){
   hideActive();
   if(Math.abs(t-drawn)>=1/25||!renderer){
     if(!loading){
       loading=true;
       import('./cinema.js').then(({qyCinema})=>{
         if(closed)return;
         renderer=qyCinema(canvas);drawn=-1;refresh()
       }).catch(fallbackPoster)
     }
     const ok=!!renderer?.draw(t,level===2160);film.classList.toggle('rendered',ok);
     if(renderer&&!ok)fallbackPoster();
     const status=ok?'实时绘制':'静态封面';
     if(label.textContent!==status)label.textContent=status;
     drawn=t
   }
   return level
  }
  if(next.level!==level&&!active&&!film.classList.contains('rendered')&&label.textContent!=='静态封面')label.textContent='静态封面';
  for(const tr of tracks.values())if(tr!==next&&tr!==active)stop(tr);
  if(!play)freeze();
  if(next.el.readyState>=1)present(next,t,play,rewound)
  return next.level
 }
 function destroy(){
  closed=true;controller.abort();freeze();
  for(const track of tracks.values()){
   resetFrame(track);
   track.el.removeAttribute('src');track.el.remove();
  }
  renderer?.destroy();tracks.clear();active=null
 }
 return {frame,freeze,destroy,get height(){return active?.el.videoHeight || 0}}
}
