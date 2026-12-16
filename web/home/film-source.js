// Native video keeps seeking byte-range based. Only load the WebGL fallback after a decode error.
export function filmPlayer(film,refresh){
 const canvas=film.querySelector('canvas'),label=film.querySelector('.source-size');
 const tracks=new Map(),controller=new AbortController();
 let active=null,closed=false,renderer=null,drawn=-1,loading=false;
 function stop(track){
  if(!track)return;
  if(!track.el.paused)track.el.pause();
  track.running=false
 }
 function prepare(level){
  if(tracks.has(level))return tracks.get(level);
  const el=document.createElement('video');
  el.muted=true;el.defaultMuted=true;el.playsInline=true;el.preload='auto';
  el.setAttribute('playsinline','');el.setAttribute('aria-hidden','true');
  el.disablePictureInPicture=true;el.tabIndex=-1;
  const track={el,running:false,failed:false,level,lastSeek:null};
  tracks.set(level,track);
  function fail(){
    if(closed||track.failed)return;
    track.failed=true;stop(track);refresh()
  }
  el.addEventListener('error',fail,{signal:controller.signal});
  el.addEventListener('canplay',refresh,{signal:controller.signal});
  el.addEventListener('seeked',refresh,{signal:controller.signal});
  film.insertBefore(el,canvas);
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
 function present(track,t,play){
  const el=track.el;
  const seeking=el.seeking,slip=Math.abs(el.currentTime-t);
  if(!seeking&&slip>(play?.26:.045)&&track.lastSeek!==t){
    track.lastSeek=t;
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
  if(el.readyState<2||el.seeking||!el.videoWidth)return;
  if(active!==track){
    if(active){stop(active);active.el.classList.remove('on-air')}
    active=track;
    el.classList.add('on-air');film.classList.remove('rendered');
    label.textContent=el.videoWidth+' × '+el.videoHeight
  }
 }
 function frame(t,level,play,warm){
  if(closed)return level;
  const next=source(level);
  if(warm&&play&&next?.level===1080&&!navigator.connection?.saveData)prepare(2160);
  if(active?.failed){
    stop(active);active.el.classList.remove('on-air');active=null
  }
  if(!next){
   if(active){stop(active);active.el.classList.remove('on-air');active=null}
   if(Math.abs(t-drawn)>=1/25||!renderer){
     if(!loading){
       loading=true;
       import('./cinema.js').then(({qyCinema})=>{
         if(closed)return;
         renderer=qyCinema(canvas);drawn=-1;refresh()
       }).catch(()=>{ /* A static cover remains if both decoders are unavailable. */ })
     }
     const ok=!!renderer?.draw(t,level===2160);film.classList.toggle('rendered',ok);
     const status=ok?'实时绘制':'静态封面';
     if(label.textContent!==status)label.textContent=status;
     drawn=t
   }
   return level
  }
  if(next.level!==level&&!active&&!film.classList.contains('rendered')&&label.textContent!=='静态封面')label.textContent='静态封面';
  for(const tr of tracks.values())if(tr!==next&&tr!==active)stop(tr);
  if(!play)freeze();
  if(next.el.readyState>=1)present(next,t,play)
  return next.level
 }
 function destroy(){
  closed=true;controller.abort();freeze();
  for(const track of tracks.values()){
   track.el.removeAttribute('src');track.el.remove();
  }
  renderer?.destroy();tracks.clear();active=null
 }
 return {frame,freeze,destroy,get height(){return active?.el.videoHeight || 0}}
}
