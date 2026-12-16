/* Keep the first three scenes deliberate. Wheel momentum stays in the scene it opened.
   The device, price and footer sections retain browser scrolling. */
import { cancelChapterJump, setChapterJump } from './scroll.js'
function wheelIntent(){
 let last=-Infinity,sign=0,sum=0,spent=false,peak=0,tail=0,opposite=0;
 function reset(){last=-Infinity;sign=sum=peak=tail=opposite=0;spent=false}
 function step(delta,time){
  const mag=Math.abs(delta),next=Math.sign(delta),gap=time-last;
  if(!next)return 0;
  // A one-pixel rebound between two positive events is not a new gesture.
  const flipped=next!==sign;
  if(sign&&flipped&&gap<=165){
    opposite+=mag;last=time;
    if(opposite<14)return 0;
    delta=next*opposite
  }
  opposite=0;
  const newPush=spent&&tail>=4&&mag>Math.max(26,peak*.6)&&gap>44;
  const fresh=flipped||gap>165||newPush;
  if(fresh){sign=next;sum=0;spent=false;peak=0;tail=0}
  last=time;peak=Math.max(peak,mag);
  tail=mag<Math.max(4,peak*.19)?tail+1:0;
  if(spent)return 0;
  sum+=Math.abs(delta);
  if(sum<14)return 0;
  spent=true;return next
 }
 return {step,reset}
}
export function sceneGate({root,readY,span,disabled,deviceTop,moving}){
 const dispose=[],intent=wheelIntent();

 let locked=false,touch=null,guard=false,guardTimer=0,landing=null;
 function listen(el,name,cb,passive){
   el.addEventListener(name,cb,{passive});
   dispose.push(()=>el.removeEventListener(name,cb))
 }
 const sameView=()=>root.isConnected&&!document.querySelector('dialog[open],#public-links.open');
 const shouldIgnore=target=>target.closest?.('input,textarea,select,[contenteditable=true],dialog');
 function destination(i){
   cancelChapterJump?.();
   const top=i===3?deviceTop():i*span();
   window.scrollTo({top:Math.max(0,top),behavior:'instant'})
 }
 function releaseGuard(){clearTimeout(guardTimer);guard=false}
 function stopLanding(){
   if(!landing)return;
   cancelAnimationFrame(landing.frame);landing=null;
   if(cancelChapterJump===stopLanding)setChapterJump(null)
 }
 // Repositioning inside the sticky track is invisible. Beyond its bottom edge,
 // every pixel still moves the complete skyline, so finish the visible distance
 // on a short, interruptible curve instead of seeking straight to that edge.
 function glideTo(target){
   cancelChapterJump?.();releaseGuard();
   const el=window,start=readY(),distance=target-start,h=span();
   const duration=Math.max(135,Math.min(540,94+Math.sqrt(Math.abs(distance))*15.5));
   const run={direction:Math.sign(distance),frame:0,top:start};
   landing=run;setChapterJump(stopLanding);
   // Freeze any pending native wheel animation at the current pixel.
   el.scrollTo({top:start,behavior:'instant'});
   let last=null,elapsed=0;
   function tick(t){
     if(landing!==run)return;
     if(!sameView()||disabled()||span()!==h||Math.abs(readY()-run.top)>1.5){
       stopLanding();return
     }
     // Elapsed wall time may include a suspended tab or a missed render.
     // Bound the visible step instead of skipping the entire return.
     elapsed+=last===null?8:Math.min(25,Math.max(0,t-last));
     last=t;
     const u=Math.min(1,elapsed/duration);
     run.top=u===1?target:start+distance*u*u*(3-2*u);
     el.scrollTo({top:run.top,behavior:'instant'});
     if(u===1)stopLanding();
     else run.frame=requestAnimationFrame(tick)
   }
   run.frame=requestAnimationFrame(tick)
 }
 function guardReverse(){
   if(!guard)return;
   if(disabled()||cancelChapterJump||!sameView()){releaseGuard();return}
   clearTimeout(guardTimer);guardTimer=setTimeout(releaseGuard,260);
   if(readY()<2*span()-.5){locked=true;destination(2)}
 }
 function jump(i){
   releaseGuard();intent.reset();locked=false;
   if(i===2&&readY()>span()*2+2&&!disabled())glideTo(span()*2);
   else destination(i)
 }
 const index=y=>Math.min(2,Math.max(0,Math.round(y/span())));
 function wheel(e){
   if(!sameView()||disabled()||!e.cancelable||e.defaultPrevented||e.ctrlKey||e.metaKey||e.shiftKey||shouldIgnore(e.target))return;
   const y=readY(),h=span();
   if(!h||!e.deltaY||Math.abs(e.deltaX)>Math.abs(e.deltaY))return;
   const dy=e.deltaY*(e.deltaMode===1?18:e.deltaMode===2?h:1),direction=Math.sign(dy);
   const backEdge=2*h;
   releaseGuard();
   if(landing){
     const next=intent.step(dy,e.timeStamp);
     if(landing.direction===direction||!next){e.preventDefault();return}
     stopLanding();intent.reset();locked=false
   }
   if(y>backEdge+2){
     // Chrome can deliver the last smooth-scroll frame after the wheel burst.
     // Keep a boundary for that burst only. Never snap a free scroll on idle.
     locked=false;intent.reset();
     if(dy<0){
       intent.step(dy,e.timeStamp);guard=true;guardReverse();
       if(y+dy<=backEdge+1){e.preventDefault();locked=true;glideTo(backEdge)}
     }
     return
   }
   const action=intent.step(dy,e.timeStamp);
   if(moving()===direction){e.preventDefault();locked=true;return}
   const current=index(y),forward=direction>0;
   if(current===2&&forward&&y>=backEdge-2){
     if(!action&&locked){e.preventDefault();return}
     locked=false;
     if(dy>h){e.preventDefault();glideTo(deviceTop())}
     return
   }
   if(current===0&&!forward&&y<2){locked=false;return}
   e.preventDefault();
   if(!action)return;
   locked=true;
   const next=direction>0?Math.floor((y+2)/h)+1:Math.ceil((y-2)/h)-1;
   destination(Math.max(0,Math.min(2,next)))
 }
 function touchStart(e){
   touch=null;releaseGuard();stopLanding();
   if(!sameView()||disabled()||e.touches.length!==1||shouldIgnore(e.target))return;
   const p=e.touches[0];
   touch={x:p.clientX,y:p.clientY,at:readY(),fired:false}
 }
 function move(e){
   if(!touch||disabled()||e.touches.length!==1)return;
   const finger=e.touches[0],dy=touch.y-finger.clientY,dx=touch.x-finger.clientX;
   if(touch.at>span()*2+2){
     if(dy<-10&&Math.abs(dy)>Math.abs(dx)){guard=true;guardReverse()}
     return
   }
   if(!e.cancelable)return;
   if(touch.fired){e.preventDefault();return}
   if(Math.abs(dy)>Math.abs(dx)&&Math.abs(dy)>=12&&moving()===Math.sign(dy)){
     e.preventDefault();touch.fired=true;return
   }
   if((dy>0&&touch.at>=2*span()-2)||(dy<0&&touch.at<2)||Math.abs(dx)>Math.abs(dy)){touch=null;return}
   e.preventDefault();
   if(Math.abs(dy)<28)return;
   touch.fired=true;
   jump(Math.max(0,Math.min(2,index(touch.at)+Math.sign(dy))))
 }
 function keys(e){
   if(!sameView()||disabled()||e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey||shouldIgnore(e.target)||e.target.closest?.('#public-links.open'))return;
   const sign=({ArrowDown:1,ArrowUp:-1,PageDown:1,PageUp:-1,' ':e.shiftKey?-1:1})[e.key];
   if(landing&&(sign||['Escape','Home','End'].includes(e.key))){
     if(sign===landing.direction){e.preventDefault();return}
     stopLanding()
   }
   if(!sign||(e.key===' '&&e.target.closest?.('button,a,[role=tab]')))return;
   const y=readY(),h=span();
   if(y>2*h+2||(!y&&sign<0))return;
   if(moving()===sign){e.preventDefault();return}
   if(y>=2*h-2&&sign>0)return;
   e.preventDefault();if(!e.repeat)jump(index(y)+sign)
 }
 listen(root,'wheel',wheel,false);
 listen(window,'pointerdown',stopLanding,true);
 listen(window,'resize',stopLanding,true);
 listen(window,'scroll',guardReverse,true);
 listen(root,'touchstart',touchStart,true);listen(root,'touchmove',move,false);
 for(const name of ['touchend','touchcancel'])listen(root,name,()=>{touch=null},true);
 listen(document,'keydown',keys,false);
 return {jump,destroy(){dispose.forEach(fn=>fn());intent.reset();touch=null;releaseGuard();stopLanding()}}
}
