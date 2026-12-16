export let cancelChapterJump = null
export function setChapterJump(cancel){cancelChapterJump=cancel}

export function travelTo(top,smoothMove,onArrival){
 cancelChapterJump?.();
 if(!smoothMove){window.scrollTo({top,behavior:'instant'});onArrival();return}
 const listeners=new AbortController(),opts={signal:listeners.signal,capture:true,passive:true};
 const y=()=>window.scrollY;
 let timer;
 function done(){
  if(cancelChapterJump!==cancel)return;
  clearTimeout(timer);listeners.abort();cancelChapterJump=null
 }
 function cancel(){
  if(cancelChapterJump!==cancel)return;
  const current=y();done();window.scrollTo({top:current,behavior:'instant'})
 }
 cancelChapterJump=cancel;
 for(const evt of ['wheel','touchstart','pointerdown'])window.addEventListener(evt,cancel,opts);
 window.addEventListener('keydown',e=>{
  if(['ArrowUp','ArrowDown','Home','End','PageUp','PageDown',' ','Escape'].includes(e.key))cancel()
 },opts);
 window.addEventListener('scroll',()=>{if(Math.abs(y()-top)<1){done();onArrival()}},opts);
 timer=setTimeout(done,1600);
 window.scrollTo({top,behavior:'smooth'})
}
