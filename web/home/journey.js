/* Discrete gestures choose the first scenes. The animation runs on its own clock. */
import { bound, smooth, FLIGHT_END } from './motion.js'
import { qyAirfield } from './airfield.js'
import { sceneGate } from './gestures.js'
import { toggleTop } from './navigation.js'

function birdPose(u,returning,x,y,small){
 const t=bound(u),e=smooth(0,1,t),s=Math.sin(t*Math.PI);
 const dx=returning?(.32-x)*e-.058*s:(1.025-x)*Math.pow(t,1.63)+.043*s;
 const dy=returning?((small?.19:.17)-y)*e-.068*s:(.13-y)*e-.097*s;
 const size=.044+.956*Math.pow(1-t,1.78);
 return {x:x+dx,y:y+dy,scale:size,angle:(returning?27:-14)*s+4*Math.sin(2*Math.PI*t),alpha:1-smooth(.9,1,t)}
}
function skyTrails(canvas){
 const ctx=canvas.getContext('2d',{alpha:true});
 let w=1,h=1,z=1,seed=341,clean=true;
 const rand=()=>((seed=seed*16807%2147483647)/2147483647);
 const dust=Array.from({length:510},()=>({t:rand(),d:(rand()-.5)*rand(),a:rand()*6.283,r:rand(),phase:rand()}));
 const resize=(W,H)=>{
   if(!ctx)return;
   w=W;h=H;z=Math.min(1.5,window.devicePixelRatio||1,1900/Math.max(w,h));
   canvas.width=Math.max(1,Math.round(w*z));canvas.height=Math.max(1,Math.round(h*z));
   ctx.setTransform(z,0,0,z,0,0);clean=true
 };
 function clear(){if(ctx&&!clean){ctx.clearRect(0,0,w,h);clean=true}}
 function draw(u,returning,x,y,speed,mix,clock){
  clear();if(!ctx||u<=0||u>=1)return;clean=false;
  const mobile=w<740,sign=returning?-1:1,ramp=smooth(.025,.20,u)*(1-smooth(.88,1,u));
  const look=t=>birdPose(bound(t),returning,x,y,mobile);
  const limit=mobile?154:410;
  const length=.06+.18*ramp+.12*speed;
  // Three fine streamlines emerge from behind the projected paper wing.
  for(let j=-1;j<=1;j++){
    ctx.beginPath();
    for(let i=0;i<=36;i++){
      const f=i/36, p=look(u-sign*length*f),wave=Math.sin(f*4.3-u*4);
      const sx=p.x*w-sign*f*w*.06,sy=p.y*h+(j*10+wave*12)*f;
      if(i===0)ctx.moveTo(sx,sy);else ctx.lineTo(sx,sy)
    }
    ctx.strokeStyle=mix>.42?'#d3eeff':'#6d9ff3';
    ctx.lineWidth=j===0?1.6:.8;ctx.globalAlpha=(j===0?.56:.31)*ramp;ctx.stroke()
  }
  for(let i=0;i<limit;i++){
   const q=dust[i],f=(q.t+.11*clock)%1;
   const t=u-sign*f*length;
   const p=look(t),p2=look(t+sign*.008);
   const fan=(.008+.131*f*f)*Math.min(h,w);
   const xx=p.x*w-sign*f*w*.06+q.d*fan*.62, yy=p.y*h+q.d*fan+Math.sin(f*4.3-u*4)*f*12;
   const l=.14+q.r*.47+speed*.76;
   ctx.globalAlpha=(1-f)*(.4+.58*q.r)*ramp;
   ctx.strokeStyle=mix>.35?(q.r>.45?'#ffffff':'#8fceff'):(q.r>.7?'#2c59ea':'#5da5ff');
   ctx.lineWidth=.55+q.r*1.08;
   ctx.beginPath();ctx.moveTo(xx,yy);ctx.lineTo(xx+((p2.x-p.x)*w+sign*2)*l,yy+(p2.y-p.y)*h*l);ctx.stroke()
  }
  // A small radial spray is synchronized with depth, not a continuous screen saver.
  if(mix>.28){
   const cx=w*.756,cy=h*.54;
   for(let i=0;i<(mobile?48:164);i++){
    const q=dust[i],t=(q.phase+u*1.35)%1, radius=.028+t*t*1.1;
    const dx=w*Math.cos(q.a),dy=h*.68*Math.sin(q.a);
    const span=(.003+speed*q.r*.098)*radius;
    ctx.globalAlpha=(1-smooth(.6,1,t))*ramp*mix*(.17+.57*q.r);
    ctx.strokeStyle=i%5?'#bae4ff':'#fff';ctx.lineWidth=.6+q.r;
    ctx.beginPath();ctx.moveTo(cx+dx*radius,cy+dy*radius);ctx.lineTo(cx+dx*(radius+span),cy+dy*(radius+span));ctx.stroke()
   }
  }
  ctx.globalAlpha=1
 }
 return {resize,draw,clear}
}
function collapsibleHeader(mast,listen){
 const peek=mast.querySelector('.nav-peek'),head=mast.querySelector('.head'),menu=head.querySelector('.hamb');
 let compact=false,expanded=false,timer=0,keyboard=false;
 const small=()=>head.clientWidth>0&&getComputedStyle(menu).display!=='none';
 function closeMenu(){if(menu.getAttribute('aria-expanded')==='true')toggleTop(menu)}
 function show(){
   const shrunk=compact&&!expanded;
   mast.classList.toggle('compact',compact);
   mast.classList.toggle('revealed-nav',expanded);
   peek.setAttribute('aria-expanded',String(expanded));peek.tabIndex=shrunk?0:-1;head.inert=shrunk
 }
 function fold(){
   clearTimeout(timer);keyboard=false;
   if(!expanded)return;
   closeMenu();expanded=false;show()
 }
 function open(keyOrTap=false){
   clearTimeout(timer);if(!compact)return;
   if(expanded&&!keyOrTap)return;
   expanded=true;keyboard=keyOrTap;show();
   if(keyOrTap){
     if(small()){if(menu.getAttribute('aria-expanded')!=='true')toggleTop(menu)}
     else head.querySelector('button').focus({preventScroll:true})
   }
 }
 function onScroll(next,night){
   mast.classList.toggle('night',night);mast.classList.toggle('scrolled',next);
   if(compact===next)return;
   clearTimeout(timer);
   compact=next;expanded=keyboard=false;closeMenu();show()
 }
 listen(peek,'pointerenter',e=>{if(e.pointerType==='mouse'&&!small())open()});
 listen(peek,'click',()=>open(true));
 listen(mast,'pointerenter',()=>clearTimeout(timer));
 listen(mast,'pointerleave',e=>{
   if(e.pointerType!=='mouse'||keyboard||!expanded)return;
   clearTimeout(timer);timer=setTimeout(fold,140)
 });
 listen(mast,'keydown',e=>{
   if(e.key==='Tab')keyboard=true;
   if(e.key==='Escape'&&expanded){fold();peek.focus({preventScroll:true})}
 });
 listen(document,'focusin',e=>{if(expanded&&!mast.contains(e.target))fold()});
 listen(document,'pointerdown',e=>{if(expanded&&!mast.contains(e.target))fold()});
 show();
 return {onScroll,fold,destroy(){clearTimeout(timer)}}
}
// A chapter advances by elapsed time. Movement in the opposite direction
// starts at the live pose, including when the previous trip was interrupted.
function turnClock(choose,outDuration,backDuration){
 let wanted=0,phase=0,from=0,began=0,duration=0,returning=false,hidden=false,stamp=0;
 const state={value:0,dir:1,returning:false,running:false};
 function read(){
  const p=smooth(0,1,phase);
  if(p>=FLIGHT_END)hidden=true;
  if(hidden&&p<FLIGHT_END){returning=true;hidden=false}
  if(p===0){returning=hidden=false}
  state.value=p;state.dir=wanted?1:-1;
  state.returning=returning;state.running=phase!==wanted;
  state.from=from;state.to=wanted;state.start=began;state.duration=duration;
  state.backCurve=returning||(!wanted&&hidden);
  return state
 }
 function reset(y,reduced){phase=from=wanted=reduced?0:choose(y,wanted);duration=0;return read()}
 function at(t){
  if(!duration)return;
  const u=bound((t-began)/duration);
  if(u>=1){phase=wanted;duration=0}
  else phase=from+(wanted-from)*turnEase(from,u);
  read()
 }
 function step(y,t,reduced,pastFrame){
  stamp=Math.max(stamp,t);
  if(reduced||pastFrame)return reset(y,reduced);
  at(stamp);
  const next=choose(y,wanted);
  if(next!==wanted){
   from=phase;wanted=next;began=stamp;
   duration=Math.abs(wanted-from)*(wanted?outDuration:backDuration);
   if(duration<18){duration=0;phase=wanted}
  }
  return read()
 }
 return {reset,step,get direction(){return state.running?state.dir:0}}
}
function turnEase(from,t){return from===0||from===1?t:t*t*(2-t)}
function flightTimeline(){return turnClock((y,current)=>y>=22?1:y<=7?0:current,865,975)}

// Both sheets move by exactly one viewport, at the same speed. A small pitch
// is only present between endpoints so that text comes to rest on whole pixels.
function pagePose(offset,h,centred=false){
 const shift=offset*h;
 const y=centred?`calc(-50% + ${shift}px)`:`${shift}px`;
 const tilt=-4.5*Math.sin(Math.PI*offset);
 return {transform:`translate3d(0,${y},0) perspective(${Math.max(1800,h*2.8)}px) rotateX(${Math.abs(tilt)<.0001?0:tilt}deg)`}
}
function flightPose(p,back,{W,H,bx,by}){
 const pose=birdPose(bound(p/FLIGHT_END),back,bx,by,W<740);
 return [
   {...pagePose(-p,H,true),opacity:1},
   {opacity:1-smooth(0,.13,p)},
   {opacity:smooth(.21,.72,p)},
   {transform:`scale(${1+.26*(1-p)})`},
   pagePose(1-p,H),
   {opacity:pose.alpha,transform:`translate3d(${(pose.x-bx)*W}px,${(pose.y-by)*H}px,0) rotate(${pose.angle}deg) scale(${pose.scale})`}
 ]
}
function appPose(p,back,{H}){
 return [pagePose(-p,H),pagePose(1-p,H),{opacity:p}]
}
// One sampler for compositor keyframes and the requestAnimationFrame fallback.
function sectionCamera(nodes,position){
 let previous=null,effects=[];
 function clear(){
  for(const fx of effects)fx.cancel();
  effects=[];previous=null
 }
 function apply(shot,frame){
   if(shot.running&&nodes[0].animate&&document.timeline&&shot.duration>0){
     const key=[shot.start,shot.to,shot.duration,frame.W,frame.H,frame.bx,frame.by].join('/');
     if(key===previous)return;
     const samples=nodes.map(()=>[]),count=Math.max(9,Math.ceil(shot.duration/23));
     for(let i=0;i<=count;i++){
       const p=smooth(0,1,shot.from+(shot.to-shot.from)*turnEase(shot.from,i/count));
       position(p,shot.backCurve,frame).forEach((style,k)=>samples[k].push(style))
     }
     const next=[];
     try{
       for(let k=0;k<nodes.length;k++){
         const fx=nodes[k].animate(samples[k],{fill:'both',duration:shot.duration,easing:'linear'});
         next.push(fx);fx.startTime=shot.start
       }
       clear();effects=next;previous=key;
       return
     }catch{for(const fx of next)fx.cancel()}
   }
   const still=position(shot.value,shot.returning,frame);
   still.forEach((style,k)=>Object.assign(nodes[k].style,style));
   clear()
 }
 return {apply,clear,get active(){return effects.length>0}}
}
export function mountJourney(root,wing){
 const q=sel=>root.querySelector(sel);
 const sky=q('.panorama'),launch=q('.launch'),hero=q('.opening'),pitch=q('.opening-copy'),down=q('.swoop'),bird=q('.flight');
 const ocean=q('.velocity'),photo=q('.airscape'),page=q('.chapter-frame'),tint=q('.night-tint'),mast=q('.mast');
 const speedScene=q('.speed-scene'),appsScene=q('.ecosystem'),toApps=q('.to-apps');
 const camera=sectionCamera([pitch,down,ocean,photo,page,bird],flightPose);
 const pages=sectionCamera([speedScene,appsScene,tint],appPose);
 const turn=turnClock(show=>show?1:0,710,710);
 const wind=skyTrails(q('.slipstream'));
 const air=qyAirfield(q('.stream-field'));
 const reel=q('.reel');
 const reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
 const handles=[];
 const listen=(el,type,fn)=>{el.addEventListener(type,fn,{passive:true});handles.push(()=>el.removeEventListener(type,fn))};
 const nav=collapsibleHeader(mast,listen),movie=flightTimeline();
 let W,H,topY=0,bx,by,scroll=0,delta=0,raf=0,clock=0,dead=false,staticMode=false;
 let frameT=0,progress=0,dirty=true,lastP=-1,lastTurn=-1,init=true,shrunk=false;
 let pendingHeading=null;
 const cancelFocus=()=>{pendingHeading=null};
 const rootY=()=>window.scrollY;
 const sectionTop=(el)=>el.getBoundingClientRect().top+rootY();
 const revealTargets=[...root.querySelectorAll('.reveal')];let devicesY=0,isApps=null;
 const gate=sceneGate({root,readY:rootY,span:()=>H,disabled:()=>staticMode,
  deviceTop:()=>devicesY,moving:()=>turn.direction||movie.direction});
 const appsAt=y=>!staticMode&&y-topY>=H*1.5;
 function selectPart(y){
   const next=appsAt(y);
   if(next===isApps)return;
   isApps=next;
   ocean.classList.toggle('show-apps',next);
   speedScene.inert=next;appsScene.inert=!staticMode&&!next;
   if(next)air.pulse(0)
 }
 function measure(){
  if(dead)return;
  const prevMode=staticMode,viewportHeight=window.innerHeight;
  staticMode=reduced.matches||viewportHeight<540;
  root.classList.toggle('static',staticMode);
  root.classList.toggle('motion',!staticMode);
  W=Math.max(1,sky.clientWidth);H=hero.clientHeight;
  topY=sectionTop(launch);
  bx=(bird.offsetLeft+.5*bird.offsetWidth)/W;by=(bird.offsetTop+.5*bird.offsetHeight)/Math.max(1,H);
  devicesY=sectionTop(q('.use-anywhere'));
  if(prevMode!==staticMode)isApps=null;
  selectPart(rootY());
  wind.resize(W,H);lastP=lastTurn=-1;dirty=false;
  if(init||prevMode!==staticMode){progress=movie.reset(rootY()-topY,staticMode).value;turn.reset(isApps,staticMode);init=false}
  if(staticMode){
   camera.clear();pages.clear();
   for(const el of [pitch,down,bird,photo,page,ocean,speedScene,appsScene,tint])el.removeAttribute('style');
   wind.clear();progress=0;wing?.navigate(0,1,0);
   hero.inert=ocean.inert=false;hero.removeAttribute('aria-hidden');ocean.classList.add('ready');
  }
 }
 function schedule(){
  if(!raf&&!dead&&!document.hidden)raf=requestAnimationFrame(paint)
 }
 function resized(){dirty=true;schedule()}
 function input(){
   if(dead)return;
   const y=rootY();
   const t=performance.now();
   movie.step(y-topY,t,staticMode,y>=devicesY);
   turn.step(appsAt(y),t,staticMode,y>=devicesY);
   schedule()
 }
 function paint(t){
  raf=0;if(dead||document.hidden)return;
  if(dirty)measure();
  // Only the atmospheric particles use a capped delta. The flight uses absolute time.
  const dt=frameT?Math.max(.001,Math.min(.05,(t-frameT)/1000)):1/60;clock+=dt;frameT=t;
  scroll=rootY();
  const prior=progress;
  const shot=movie.step(scroll-topY,t,staticMode,scroll>=devicesY);
  selectPart(scroll);
  const turning=turn.step(isApps,t,staticMode,scroll>=devicesY);
  const frame={W,H,bx,by};
  if(!staticMode&&(lastTurn!==turning.value||turning.running||pages.active)){
    pages.apply(turning,frame);lastTurn=turning.value
  }
  const {dir,returning}=shot;
  progress=shot.value;
  const showArrow=!staticMode&&progress===1&&!isApps&&turning.value===0&&!turning.running&&!shot.running;
  if(toApps.hidden===showArrow)toApps.hidden=!showArrow;
  const rate=Math.min(1,Math.abs(progress-prior)/dt*.74);
  delta+=(rate-delta)*(1-Math.exp(-dt*15));
  if(!staticMode&&(lastP!==progress||shot.running||camera.active)){
    const u=bound(progress/FLIGHT_END);
    const bg=smooth(.21,.72,progress);
    camera.apply(shot,frame);
    bird.style.visibility=progress>=FLIGHT_END?'hidden':'visible';
    const visible=progress<.52;
    if(hero.inert===visible||lastP<0){
     hero.inert=!visible;hero.setAttribute('aria-hidden',String(!visible));
    }
    ocean.inert=visible;ocean.classList.toggle('ready',!visible);
    wing?.navigate(u,dir,delta);wind.draw(u,returning,bx,by,delta,bg,clock);lastP=progress
  }
  shrunk=scroll>=22?true:scroll<=7?false:shrunk;
  nav.onScroll(shrunk,(staticMode?scroll>H*.9:progress>.43)&&scroll<devicesY-45);
  const crossing=!staticMode&&scroll>topY+H*2.045&&scroll<topY+H*2.92;
  mast.classList.toggle('crossing',crossing);
  if(W<=760&&scroll>=devicesY){
    const box=reel.getBoundingClientRect();
    mast.classList.toggle('over-screen',box.top<214&&box.bottom>8)
  }else mast.classList.remove('over-screen');
  if(shot.running||turning.running)schedule();
  else{
    frameT=0;
    // A focus call made at the click is lost when the destination is inert.
    if(pendingHeading){
      const heading=pendingHeading;cancelFocus();
      heading.focus({preventScroll:true})
    }
  }
 }
 const observe=window.ResizeObserver?new ResizeObserver(resized):null;
 for(const el of [sky,root])observe?.observe(el);
 const reveal=window.IntersectionObserver?new IntersectionObserver(rows=>{
  for(const {target,isIntersecting} of rows){if(isIntersecting){target.classList.add('revealed');reveal.unobserve(target)}}
 },{root:null,rootMargin:'0px 0px 72px 0px',threshold:.025}):null;
 for(const el of revealTargets)if(reveal)reveal.observe(el);else el.classList.add('revealed');
 listen(document,'visibilitychange',resized);listen(window,'resize',resized);listen(window,'scroll',input);
 for(const event of ['keydown','wheel','pointerdown','touchstart'])listen(window,event,cancelFocus);
 if(reduced.addEventListener)listen(reduced,'change',resized);
 measure();paint(performance.now());
 return {fold:nav.fold,jump:gate.jump,span:()=>H,get reduced(){return staticMode},
  focusHeading(el){pendingHeading=el;schedule()},spark(n){air?.pulse(n)},destroy(){
  dead=true;if(raf)cancelAnimationFrame(raf);
  handles.forEach(f=>f());observe?.disconnect();reveal?.disconnect();gate.destroy();nav.destroy();camera.clear();pages.clear();air?.destroy();wind.clear()
 }}
}
