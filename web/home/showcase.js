/* The clock drives a short film, then a splash and an empty workspace for each tool. */
import { icon } from './glyphs.js'
import { smooth } from './motion.js'
import { reelScenes, REEL_END, STUDIO_READY, paintStudio } from './theatre-views.js'
import { filmPlayer } from './film-source.js'
export function playback(reel){
 const shell=reel.querySelector('.player-shell');
 const get=s=>shell.querySelector(s),all=s=>[...shell.querySelectorAll(s)];
 const film=get('.cinema'),progress=get('.reel-progress'),menu=get('.quality-list'),gear=get('[data-demo=quality]');
 const tabs=all('.reel-tab'),toggles=all('[data-demo=toggle]'),levels=all('[data-demo=level]'),views=all('.tool-view');
 const code=get('.time-code'),chapter=get('.chapter-note'),elapsed=get('time'),badge=gear.querySelector('b'),bar=get('.yt-rail i');
 const zoom=get('[data-demo=zoom]'),frame=get('.reel-frame'),pointer=get('.reel-cursor'),reduce=window.matchMedia('(prefers-reduced-motion: reduce)');
 const pop=document.createElement('dialog');pop.className='cinema-modal';pop.setAttribute('aria-label','放大观看场景演示');
 const FILM_END=reelScenes[1].start,OPEN=1.9,SELECT=3.2,CLOSE=3.88;
 let visible=false,playing=true,disconnected=false,raf=0,anchor=null,position=0;
 let chosen=0,touched=false,qualityPopup=null,lastMode='',lastStep=-1,sceneIndex=-1;
 let geometry=null,zoomed=false,showControlsUntil=0;
 const time=t=>'0:'+String(Math.floor(t)).padStart(2,'0');
 const inView=()=>!disconnected&&(visible||zoomed)&&!document.hidden;
 const enabled=()=>inView()&&playing;
 const saving=()=>!!navigator.connection?.saveData;
 const movie=filmPlayer(film,()=>{if(inView()&&!playing&&sceneIndex===0)draw(position)});
 function showOptions(open){
  if(menu.hidden===open){menu.hidden=!open;geometry=null;gear.setAttribute('aria-expanded',String(open))}
 }
 function setButtons(){
  const label=playing?'暂停演示':'播放演示';
  if(label===lastMode)return;
  lastMode=label;
  for(const b of toggles){
    b.setAttribute('aria-label',label);b.title=label;
    b.innerHTML=icon(playing?'pause':'play')
  }
  shell.classList.toggle('paused',!playing)
 }
 function coordinates(){
  const b=frame.getBoundingClientRect();
  const dot=(el,x=.55,y=.55)=>{
    const r=el.getBoundingClientRect();
    return [(r.left+x*r.width-b.left)/Math.max(1,b.width),(r.top+y*r.height-b.top)/Math.max(1,b.height)]
  };
  return {tabs:tabs.map(tab=>dot(tab)),gear:dot(gear,.29),level:menu.hidden?null:dot(levels[0],.67)}
 }
 function moveCursor(t){
  const taps=saving()?[.42]:[.42,OPEN,SELECT];
  const tap=[...taps,...reelScenes.slice(1).map(s=>s.start)].find(at=>t>=at-.88&&t<=at+.46);
  if(touched||reduce.matches||tap===undefined){pointer.hidden=true;return}
  geometry ||= coordinates();
  const {tabs:spots,gear:settings,level:fourK}=geometry;
  const index=reelScenes.findIndex(s=>s.start===tap);
  const from=tap===.42?[.24,.29]:tap===OPEN?spots[0]:tap===SELECT?settings:index===1?[.71,.46]:spots[index-1];
  const to=tap===.42?spots[0]:tap===OPEN?settings:tap===SELECT?(fourK||settings):spots[index];
  const f=smooth(tap-(tap===.42?.42:.79),tap-.05,t);
  const x=from[0]+(to[0]-from[0])*f,y=from[1]+(to[1]-from[1])*f;
  pointer.hidden=false;pointer.style.left=100*x+'%';pointer.style.top=100*y+'%';
  pointer.style.opacity=String(smooth(tap-.88,tap-.68,t)*(1-smooth(tap+.1,tap+.4,t)));
  pointer.classList.toggle('pressing',Math.abs(t-tap)<.11)
 }
 function wakeFilm(){
  if(film.hidden||!playing)return;
  showControlsUntil=performance.now()+1700;
  film.classList.remove('clean-shot')
 }
 function displayFilm(t){
  const auto=!chosen&&!saving();
  const requested=chosen||(auto?(t<SELECT?1080:2160):720);
  const level=inView()?movie.frame(t,requested,enabled(),auto&&t>=1&&t<SELECT):requested;
  showOptions(qualityPopup===null?auto&&t>=OPEN&&t<CLOSE:qualityPopup);
  const number=String(level);
  if(gear.dataset.current!==number){
   gear.dataset.current=number;badge.textContent=level===2160?'4K':number+'p';
   levels.forEach(item=>item.setAttribute('aria-pressed',String(item.dataset.level===number)));
   geometry=null
  }
  // Let the lake fill the screen for one uninterrupted beat. The outer controls remain available.
  const clean=enabled()&&!reduce.matches&&t>=4.45&&t<7.12&&menu.hidden&&performance.now()>=showControlsUntil;
  film.classList.toggle('clean-shot',clean);
  bar.style.transform='scaleX('+Math.min(1,t/FILM_END)+')';
  const value=time(t)+' / '+time(FILM_END);
  if(elapsed.textContent!==value)elapsed.textContent=value
  // The menu shows the requested track. Describe only decoded frames below it.
  const quality=movie.height===2160?'4K':movie.height?movie.height+'p':'';
  const note='01　'+(t<SELECT&&!chosen?'打开 YouTube':quality?quality+' 影音':'极光影片');
  if(chapter.textContent!==note)chapter.textContent=note
 }
 function draw(t){
  const index=reelScenes.findLastIndex(s=>s.start<=t),current=reelScenes[index],age=t-current.start;
  if(index!==sceneIndex){
    sceneIndex=index;film.hidden=!!index;
    views.forEach((el,i)=>el.hidden=i+1!==index);
    tabs.forEach((tab,i)=>tab.setAttribute('aria-pressed',String(i===index)));
    if(index){qualityPopup=null;showOptions(false);movie.freeze()}
    geometry=null
  }
  if(index===0)displayFilm(t);else paintStudio(views[index-1],current,age,reduce.matches);
  const n=Math.floor(t*10+.00001);
  if(lastStep!==n){
    lastStep=n;progress.value=n;progress.style.setProperty('--played',t/REEL_END*100+'%');
    const timing=time(t)+' / '+time(REEL_END);
    code.textContent=timing;progress.setAttribute('aria-valuetext',current.label+' '+timing);
    if(index)chapter.textContent='0'+(index+1)+'　'+current.label+(reduce.matches||age>=STUDIO_READY?' · 新对话':'')
  }
  moveCursor(t);setButtons()
 }
 function tick(stamp){
  raf=0;if(!enabled())return;
  if(anchor===null)anchor=stamp-position*1000;
  // Keep fractional time across loops, including slower devices and long frames.
  const elapsed=Math.max(position,(stamp-anchor)/1000);
  position=elapsed%REEL_END;
  if(elapsed>=REEL_END){
   anchor=stamp-position*1000;
   touched=false;chosen=0;qualityPopup=null;geometry=null;lastStep=-1;showControlsUntil=0
  }
  draw(position);if(enabled())raf=requestAnimationFrame(tick)
 }
 function sync(){
  if(!enabled()){if(raf)cancelAnimationFrame(raf);raf=0;anchor=null;movie.freeze()}
  if(enabled()&&!raf)raf=requestAnimationFrame(tick)
 }
 // Only explicit play, pause and restart buttons change the playback preference.
 function seek(t){
  anchor=null;position=Math.max(0,Math.min(REEL_END,t));
  lastStep=-1;draw(position);sync()
 }
 function restart(){
   playing=true;touched=false;chosen=0;qualityPopup=null;showControlsUntil=0;seek(0)
 }
 function restore(){
  if(!zoomed)return;
  movie.freeze();zoomed=false;reel.append(shell);reel.style.removeProperty('height');
  document.documentElement.classList.remove('reel-open');
  if(pop.open)pop.close();pop.remove();zoomState();
  if(!disconnected){zoom.focus({preventScroll:true});draw(position);sync()}
 }
 function zoomState(){
  const title=zoomed?'退出放大':'放大演示';
  zoom.setAttribute('aria-expanded',String(zoomed));zoom.setAttribute('aria-label',title);zoom.title=title;
  zoom.innerHTML=icon(zoomed?'minimize-2':'maximize-2');geometry=null
 }
 function enlarge(){
  if(zoomed){restore();return}
  if(!pop.showModal)return;
  reel.style.height=reel.getBoundingClientRect().height+'px';
  movie.freeze();document.body.append(pop);pop.append(shell);zoomed=true;
  document.documentElement.classList.add('reel-open');
  zoomState();pop.showModal();zoom.focus({preventScroll:true});draw(position);sync()
 }
 function dismissQuality(){
  qualityPopup=false;draw(position);gear.focus({preventScroll:true})
 }
 function click(e){
  const b=e.target.closest('button[data-demo]');
  if(!b||!shell.contains(b))return;
  const action=b.dataset.demo,tool=reelScenes.find(s=>s.key===action);
  if(tool){
   touched=true;qualityPopup=null;chosen=0;
   seek(tool.start+(!playing&&tool.start?STUDIO_READY:0));
   return
  }
  switch(action){
   case 'zoom':enlarge();break;
   case 'restart':restart();break;
   case 'toggle':
    playing=!playing;
    seek(playing&&position>=REEL_END?0:position);break;
   case 'quality':
    touched=true;
    if(!menu.hidden)dismissQuality();
    else{qualityPopup=true;draw(position)}
    break;
   case 'level':
    touched=true;chosen=+b.dataset.level;dismissQuality();break
  }
 }
 function scrub(){touched=true;qualityPopup=null;seek(+progress.value/10)}
 function key(e){
  if(e.key!=='Escape')return;
  if(!menu.hidden){e.preventDefault();dismissQuality()}
  else if(zoomed){e.preventDefault();restore()}
 }
 function visibility(){if(inView()&&!playing)draw(position);sync()}
 function motionMode(){draw(position);sync()}
 const watch=window.IntersectionObserver?new IntersectionObserver(([entry])=>{
  visible=entry.isIntersecting&&entry.intersectionRatio>=.35;visibility()
 },{threshold:[0,.35,.7]}):null;
 function checkBounds(){
  const box=reel.getBoundingClientRect();
  const within=Math.min(innerHeight,box.bottom)-Math.max(0,box.top);
  const next=box.height>0&&within>=box.height*.35;
  if(next!==visible){visible=next;visibility()}
 }
 if(!watch){
   window.addEventListener('scroll',checkBounds,{passive:true});
   window.addEventListener('resize',checkBounds,{passive:true});
   checkBounds()
 }
 const resize=window.ResizeObserver?new ResizeObserver(()=>{geometry=null}):null;
 resize?.observe(frame);watch?.observe(reel);
 pop.addEventListener('cancel',e=>{e.preventDefault();restore()});
 pop.addEventListener('click',e=>{if(e.target===pop)restore()});
 document.addEventListener('visibilitychange',visibility);
 reduce.addEventListener?.('change',motionMode);
 shell.addEventListener('click',click);shell.addEventListener('keydown',key);progress.addEventListener('input',scrub);
 film.addEventListener('pointermove',wakeFilm,{passive:true});
 film.addEventListener('pointerdown',wakeFilm,{passive:true});
 draw(0);sync()
 return {destroy(){
   disconnected=true;sync();watch?.disconnect();resize?.disconnect();restore();movie.destroy();
   window.removeEventListener('scroll',checkBounds);window.removeEventListener('resize',checkBounds);
   shell.removeEventListener('click',click);shell.removeEventListener('keydown',key);progress.removeEventListener('input',scrub);
   film.removeEventListener('pointermove',wakeFilm);film.removeEventListener('pointerdown',wakeFilm);
   document.removeEventListener('visibilitychange',visibility);reduce.removeEventListener?.('change',motionMode)
 }}
}
