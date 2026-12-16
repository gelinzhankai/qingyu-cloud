/* 轻羽云 · 应用页的光粒。画面位于可操作内容之后，指针只提供目标位置。 */
export function qyAirfield(canvas) {
  const box = canvas?.parentElement;
  const ctx = canvas?.getContext?.('2d', {alpha:true});
  if (!box || !ctx) return {pulse(){}, destroy(){}};

  const {min,max,abs,sqrt,sin,cos,exp,PI,round} = Math;
  const clamp = x => max(0,min(1,x));
  const smooth = x => (x=clamp(x), x*x*(3-2*x));
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const colours = ['#467bff','#60baff','#87ecff','#cedfff','#a395ff'];
  const pens = [1.05,1.75,2.55,3.28];
  const alphas = [.09,.21,.40,.64,.83,.98];
  const buckets = Array.from({length:colours.length*pens.length*alphas.length},()=>[]);
  const dispose = [], particles = [], guards = [];
  const before = {events:canvas.style.pointerEvents, hidden:canvas.getAttribute('aria-hidden')};
  let width=0,height=0,dpr=0,scale=1,rx=0,ry=0;
  let dead=false,visible=!window.IntersectionObserver,away=false,lost=false;
  let dirty=true,measureCopy=true,rectDirty=true,frameId=0,prev=null,rect=null;
  let phase=0,pulseAt=-Infinity,tone=0,coastUntil=0,releaseAt=Infinity;
  const pointer = {inside:false,clientX:0,clientY:0,x:.5,y:.5};
  // Near particles brake sooner than distant ones. The intervening field can
  // stretch freely when direction changes, even after the mouse has stopped.
  const rings = [3.25,3.95,4.9,6.1,7.6].map(k=>({k,x:.5,y:.5,vx:0,vy:0}));
  function listen(el,type,fn,capture=false){
    el.addEventListener(type,fn,{passive:true,capture});
    dispose.push(()=>el.removeEventListener(type,fn,capture))
  }
  canvas.style.pointerEvents='none';
  canvas.setAttribute('aria-hidden','true');

  // Exact critically damped motion under a constant target over one frame.
  // A long frame never makes a particle explode or cross back and forth.
  function advance(layer,dt){
    const {k,x,y,vx,vy}=layer,decay=exp(-k*dt);
    const dx=x-pointer.x,dy=y-pointer.y;
    const mx=(vx+k*dx)*dt,my=(vy+k*dy)*dt;
    layer.x=pointer.x+(dx+mx)*decay;
    layer.y=pointer.y+(dy+my)*decay;
    layer.vx=(vx-k*mx)*decay;
    layer.vy=(vy-k*my)*decay;
    const remaining=max((abs(dx)+abs(vx)/k)*width,(abs(dy)+abs(vy)/k)*height);
    if(remaining<.38){
      layer.x=pointer.x;layer.y=pointer.y;layer.vx=layer.vy=0;
      return false
    }
    return true
  }

  function build(){
    particles.length=0;
    let seed=231761;
    const random=()=>((seed=seed*16807%2147483647)/2147483647);
    const size=sqrt(width*height);
    const amount=round(min(350,max(112,size*.183)));
    scale=min(1.28,max(.7,size/1260));
    const short=min(width,height);
    rx=min(width*.44,max(short*.53,min(width,height*2.25)*.305));
    ry=min(height*.477,max(short*.405,min(height,width*1.55)*.47));
    // Golden-angle sampling leaves irregular space between the little strokes,
    // without a hard circumference or a straight seam when the ring opens.
    for(let i=0;i<amount;i++){
      const z=random(),colour=random(),type=random();
      const soft=type<.19,rim=type>=.39;
      const layer=min(4,Math.floor(z*5));
      const grain=(random()+random()+random()-1.5);
      const radius=rim?.988+grain*.127+(z-.5)*.075:
        soft?.28+random()*1.2:.90+grain*.45;
      const hue=colour<.25?0:colour<.58?1:colour<.76?2:colour<.9?3:4;
      const pen=soft?0:z<.23?0:z<.51?1:z<.85?2:3;
      const angle=i*PI*(3-sqrt(5))+(random()-.5)*.14;
      particles.push({
        layer,radius,angle,rim,seed:random()*2*PI,
        curl:(random()-.5)*(rim?.28:.64),spin:(.025+random()*.074)*(i%7===0?-1:1),
        length:(soft?.65+random()*1.8:(rim?3.5:1.45)+random()*3.35+z*2.15)*scale,
        alpha:(soft?.13+random()*.23:(rim?.59:.35)+random()*.47)*(.74+.37*z),
        bucket:(hue*pens.length+pen)*alphas.length
      })
    }
  }

  // Measure layout only when the category, size or typography changes. Leave
  // space around the actual labels and controls, not an empty centre rectangle.
  function measure(){
    guards.length=0;
    for(const el of box.querySelectorAll('.app-copy h2,.app-copy .segments,.app-tile,.app-copy .r-link')){
      let x=0,y=0,node=el;
      while(node&&node!==box){x+=node.offsetLeft;y+=node.offsetTop;node=node.offsetParent}
      if(node!==box||!el.offsetWidth||!el.offsetHeight)continue;
      const halfW=el.offsetWidth*.5,halfH=el.offsetHeight*.5;
      guards.push({x:x+halfW,y:y+halfH,w:halfW+3,h:halfH+3})
    }
    measureCopy=false
  }
  function room(x,y){
    let factor=1;
    const pad=23*scale;
    for(const guard of guards){
      const dy=abs(y-guard.y)-guard.h;
      if(dy>=pad)continue;
      const dx=abs(x-guard.x)-guard.w;
      if(dx<pad)factor=min(factor,.085+.915*smooth(max(dx,dy)/pad))
    }
    return factor
  }

  function paint(now){
    ctx.clearRect(0,0,width,height);
    ctx.lineCap='round';
    for(const bucket of buckets)bucket.length=0;
    const age=(now-pulseAt)/1100;
    const wave=age>=0&&age<1?sin(age*PI)**2:0;
    const flight=clamp((coastUntil-now)/720);
    const radius=min(rx,ry);
    for(const p of particles){
      const a=rings[p.layer],b=rings[(p.layer+1)%rings.length];
      const vx=(.82*a.vx+.18*b.vx)*width,vy=(.82*a.vy+.18*b.vy)*height;
      const velocity=sqrt(vx*vx+vy*vy);
      const lift=clamp(velocity/(radius*2.7));
      const angle=p.angle+phase*p.spin+.046*sin(p.seed+phase*.62);
      const ux=cos(angle),uy=sin(angle);
      const tangent=(ux*vy-uy*vx)/(velocity+radius*.7);
      const impulse=wave*(.57+.43*cos(angle*2+tone*1.7));
      const r=p.radius+.045*sin(p.seed+phase*.92)+.135*impulse+.054*lift;
      const twist=.066*tangent+.018*wave*sin(p.seed+angle);
      const x=(.82*a.x+.18*b.x)*width+rx*(ux*r-uy*twist);
      const y=(.82*a.y+.18*b.y)*height+ry*(uy*r+ux*twist);
      if(x<-20||y<-20||x>width+20||y>height+20)continue;
      const shimmer=.93+.07*sin(phase*1.65+p.seed);
      const alpha=p.alpha*room(x,y)*shimmer*(1+.27*lift+.43*impulse+.08*flight);
      if(alpha<.066)continue;
      const band=alpha<.16?0:alpha<.31?1:alpha<.51?2:alpha<.72?3:alpha<.91?4:5;
      const heading=p.rim?Math.atan2(ry*ux,-rx*uy):angle;
      const tilt=heading+p.curl+.12*sin(p.seed+phase*.85)+.18*tangent;
      const half=p.length*(.50+.22*lift+.27*impulse);
      const dx=half*cos(tilt)+vx*.0011,dy=half*sin(tilt)+vy*.0011;
      buckets[p.bucket+band].push(x-dx,y-dy,x+dx,y+dy)
    }
    for(let i=0;i<buckets.length;i++){
      const lines=buckets[i];
      if(!lines.length)continue;
      const pen=Math.floor(i/alphas.length);
      ctx.strokeStyle=colours[Math.floor(pen/pens.length)];
      ctx.globalAlpha=alphas[i%alphas.length];
      ctx.lineWidth=pens[pen%pens.length]*scale;
      ctx.beginPath();
      for(let j=0;j<lines.length;j+=4){
        ctx.moveTo(lines[j],lines[j+1]);ctx.lineTo(lines[j+2],lines[j+3])
      }
      ctx.stroke()
    }
    ctx.globalAlpha=1
  }

  const live=()=>!dead&&visible&&!away&&!lost&&!document.hidden&&width>0&&height>0;
  function schedule(){
    if(!frameId&&live())frameId=requestAnimationFrame(frame)
  }
  function centre(){
    pointer.inside=false;pointer.x=pointer.y=.5;releaseAt=Infinity
  }
  function calm(){
    if(frameId)cancelAnimationFrame(frameId);
    frameId=0;prev=null;pulseAt=-Infinity;coastUntil=0;
    for(const ring of rings){ring.x=ring.y=.5;ring.vx=ring.vy=0}
    centre();rectDirty=dirty=true
  }
  function pulse(index=0){
    if(dead)return;
    measureCopy=dirty=true;
    if(live()&&!reduced.matches){
      tone=Number(index)||0;pulseAt=performance.now();coastUntil=pulseAt+1250
    }
    schedule()
  }
  function sync(){
    if(dead)return;
    if(!live()||reduced.matches)calm();
    if(!live())return;
    rectDirty=true;pulse(tone)
  }
  function resize(force=false){
    if(dead||lost)return;
    const w=box.clientWidth,h=box.clientHeight;
    const ratio=min(2,window.devicePixelRatio||1,sqrt(3100000/max(1,w*h)));
    if(force!==true&&width===w&&height===h&&dpr===ratio)return;
    width=w;height=h;dpr=ratio;
    if(!w||!h)return calm();
    canvas.width=max(1,round(w*ratio));canvas.height=max(1,round(h*ratio));
    ctx.setTransform(canvas.width/w,0,0,canvas.height/h,0,0);
    rectDirty=measureCopy=true;build();sync()
  }
  function frame(now){
    frameId=0;
    if(!live())return;
    if(measureCopy)measure();
    if(now>=releaseAt)centre();
    if(rectDirty&&pointer.inside){
      rect=canvas.getBoundingClientRect();rectDirty=false;
      pointer.x=clamp((pointer.clientX-rect.left)/(rect.width||width));
      pointer.y=clamp((pointer.clientY-rect.top)/(rect.height||height))
    }
    const dt=prev===null?1/60:max(0,(now-prev)*.001);
    let active=false;
    if(!reduced.matches){
      for(const ring of rings)if(advance(ring,dt))active=true;
      if(now<coastUntil||releaseAt<Infinity)active=true;
      if(active)phase+=min(.085,dt)*max(.04,smooth((coastUntil-now)/950))
    }
    if(dirty||active||prev!==null)paint(now);
    dirty=false;prev=active?now:null;
    if(active)schedule()
  }
  function point(event){
    if(!live()||reduced.matches||event.isPrimary===false)return;
    if(event.pointerType==='touch'&&event.type==='pointermove')return;
    pointer.clientX=event.clientX;pointer.clientY=event.clientY;
    pointer.inside=rectDirty=true;
    const now=performance.now();
    releaseAt=event.pointerType==='touch'?now+600:Infinity;
    coastUntil=now+1450;
    schedule()
  }
  function release(){
    if(!pointer.inside||!live()||reduced.matches)return;
    const now=performance.now();
    releaseAt=now+105;coastUntil=now+1300;schedule()
  }
  function scroll(event){
    if(!live()||!pointer.inside||reduced.matches)return;
    if(event.target!==document&&event.target!==window&&!event.target?.contains?.(box))return;
    rectDirty=true;schedule()
  }
  function destroy(){
    if(dead)return;
    dead=true;calm();
    for(const remove of dispose)remove();
    dispose.length=particles.length=guards.length=buckets.length=0;
    if(!lost)ctx.clearRect(0,0,width,height);
    canvas.style.pointerEvents=before.events;
    if(before.hidden===null)canvas.removeAttribute('aria-hidden');
    else canvas.setAttribute('aria-hidden',before.hidden)
  }

  listen(box,'pointermove',point);listen(box,'pointerdown',point);
  listen(box,'pointerleave',release);listen(box,'pointercancel',release);
  listen(window,'scroll',scroll,true);listen(window,'resize',resize);
  listen(window,'pagehide',()=>{away=true;sync()});
  listen(window,'pageshow',()=>{away=false;sync()});
  listen(document,'visibilitychange',sync);
  listen(canvas,'contextlost',()=>{lost=true;calm()});
  listen(canvas,'contextrestored',()=>{lost=false;resize(true)});
  if(reduced.addEventListener)listen(reduced,'change',sync);
  else {reduced.addListener(sync);dispose.push(()=>reduced.removeListener(sync))}
  if(window.ResizeObserver){
    const observer=new ResizeObserver(()=>{
      measureCopy=dirty=true;resize();schedule()
    });
    observer.observe(box);
    for(const part of box.querySelectorAll('.app-copy,#app-spot'))observer.observe(part);
    dispose.push(()=>observer.disconnect())
  }
  if(window.IntersectionObserver){
    const observer=new IntersectionObserver(([entry])=>{
      visible=entry.isIntersecting&&entry.intersectionRatio>0;sync()
    },{threshold:[0,.01]});
    observer.observe(box);dispose.push(()=>observer.disconnect())
  }
  resize();
  return {pulse,destroy}
}
