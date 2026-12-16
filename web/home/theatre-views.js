/* The same logo travels from the centre to its final title position.
   Project names and empty composers are illustrations. They never collect user input. */
import { icon, mark } from './glyphs.js'
export const reelScenes=[
 {key:'youtube',label:'YouTube',start:0},
 {key:'chatgpt',label:'ChatGPT',start:8,title:'我们来构建什么？',hint:'描述你想创建的应用',mode:'画布',model:'ChatGPT',turn:-22},
 {key:'claude',label:'Claude',start:13,title:'今天想做点什么？',hint:'描述一个想法，或添加项目文件',mode:'代码',model:'Sonnet',turn:21},
 {key:'antigravity',label:'Antigravity',start:18,title:'这次想搭建什么？',hint:'描述任务，用 @ 添加上下文',mode:'Planning',model:'Gemini',turn:-7}
];
export const REEL_END=23;
const textParts=typeof Intl.Segmenter==='function'?new Intl.Segmenter('zh-CN',{granularity:'grapheme'}):null;
for(const scene of reelScenes.slice(1)){
 scene.letters=textParts?Array.from(textParts.segment(scene.title),g=>g.segment):Array.from(scene.title)
}
function emptyWorkspace({key,hint,mode,model}){
 const claude=key==='claude',agent=key==='antigravity';
 const chevron=icon('chevron-down');
 const badge=(name,text,cls='')=>`<span class="${cls}">${icon(name)}${text}</span>`;
 const top=claude?mark('claude-text'):agent?mark('antigravity-text'):badge('square-pen','新对话');
 const rail=claude?'':`<div class="workspace-rail">${['folder','search','git-branch','code-xml'].map(n=>icon(n)).join('')}<span class="spacer"></span>${icon('settings')}</div>`;
 const project=agent?'Playground':'aurora';
 return `<div class="workspace" aria-hidden="true">
   <div class="workspace-bar">${icon('panel-left')}${top}<span class="spacer"></span>
    ${claude?'<span class="claude-mode">对话 <b>代码</b></span>':''}
    ${icon('ellipsis')}
   </div>
   ${rail}
   <div class="work-folder">${icon('folder-open')} ${project} ${chevron}</div>
   <div class="work-body">
    <div class="composer">
     <span class="blank-line"><i></i>${hint}</span>
     <div class="compose-actions">
      ${icon('plus')}
      <span class="work-mode">${icon(agent?'list-filter':'code-xml')}${mode} ${chevron}</span>
      <span class="spacer"></span>
      <span class="work-model">${model} ${chevron}</span>
      ${icon(claude?'audio-lines':'mic')}
      <span class="demo-send">${icon('arrow-up')}</span>
     </div>
    </div>
    <div class="work-environment">
      ${badge('laptop','本地')}${chevron}
      ${badge('git-branch','main')}${chevron}
      <span class="spacer"></span>${badge('file-text','App.tsx','active-file')}
    </div>
   </div>
 </div>`
}
function reelBrand(scene){
 const {key,label,title}=scene;
 return `<div class="tool-view tool-${key}" data-workspace="${key}" role="img" aria-label="${label} · ${title} 新对话工作区，等待输入" hidden>
    <div class="work-logo" aria-hidden="true">${mark(key)}</div>
    <div class="work-welcome" aria-hidden="true"><span class="typed-title"></span><i></i></div>
    ${emptyWorkspace(scene)}
 </div>`
}
/* One clock keeps seeking, pausing and resizing deterministic. */
export const STUDIO_READY=2.82;
function studioFrame(scene,age,reduced){
 const ease=(a,b,t)=>{const u=Math.max(0,Math.min(1,(t-a)/(b-a)));return u*u*(3-2*u)};
 const t=reduced?5:Math.max(0,age);
 const entry=ease(0,.31,t),land=ease(.58,1.19,t);
 const visible=Math.min(1,.04+ease(0,.17,t));
 const rise=Math.sin(Math.PI*land);
 const size=(1.25+.79*entry+.065*Math.sin(Math.PI*ease(.04,.46,t)))*(1-land)+land;
 const typed=Math.floor(Math.min(1,Math.max(0,(t-1.22)/.94))*scene.letters.length+1e-5);
 const state=t<.58?'entrance':t<1.19?'landing':t<2.31?'typing':t<STUDIO_READY?'workspace':'ready';
 return {
  state,word:scene.letters.slice(0,typed).join(''),cursor:t>=1.19&&t<2.31,
  visible,size,turn:(1-entry)*scene.turn,travel:1-land,lift:1.75*rise,
  frame:ease(2.31,2.63,t),project:ease(2.33,2.67,t),composer:ease(2.38,2.76,t),tools:ease(2.47,STUDIO_READY,t)
 }
}
export function paintStudio(view,scene,age,reduced){
 const prev=view.dataset.state;
 if(prev==='ready'&&(reduced||age>=STUDIO_READY))return;
 const shot=studioFrame(scene,age,reduced);
 const typed=view.querySelector('.typed-title');
 if(typed.textContent!==shot.word)typed.textContent=shot.word;
 if(prev!==shot.state)view.dataset.state=shot.state;
 view.classList.toggle('waiting',shot.state==='ready');
 view.classList.toggle('typing',shot.cursor);
 const set=(key,value,unit='')=>{
  const token='--'+key,formatted=Number(value.toFixed(5))+unit;
  if(view.style.getPropertyValue(token)!==formatted)view.style.setProperty(token,formatted)
 };
 set('icon-alpha',shot.visible);set('icon-scale',shot.size);set('icon-turn',shot.turn,'deg');
 set('to-center',shot.travel);set('arch',shot.lift,'cqw');
 set('work-frame',shot.frame);set('work-folder',shot.project);
 set('work-panel',shot.composer);set('work-tools',shot.tools)
}
export function theatre(){
 const tab=({key,label})=>`<button type="button" class="reel-tab" data-demo="${key}" aria-pressed="false" aria-label="播放 ${label} 场景" title="${label}">${mark(key)}<span>${label}</span></button>`;
 return `<section id="explore-demo" class="reel reveal" aria-label="4K 影音与 AI 工具场景演示">
  <div class="player-shell">
   <div class="reel-frame">
    <div class="reel-nav">${reelScenes.map(tab).join('')}
     <button type="button" data-demo="zoom" title="放大演示" aria-label="放大演示" aria-expanded="false">${icon('maximize-2')}</button>
    </div>
    <div class="reel-scene">
     <div class="cinema">
      <img data-fallback="/assets/aurora.webp" data-fallback-set="/assets/aurora-720.webp 720w, /assets/aurora.webp 1280w" sizes="(max-width:760px) 92vw, 54vw" width="1280" height="720" decoding="async" alt="雪峰与湖面上空的北极光" draggable="false">
      <canvas aria-hidden="true"></canvas>
      <div class="quality-list" role="group" aria-label="演示画质" hidden>
       <div>画质</div>
       ${[2160,1080,720].map(k=>`<button data-demo="level" data-level="${k}" aria-pressed="false">${icon('check')}${k}p ${k===2160?'<b>4K</b>':''}</button>`).join('')}
      </div>
      <div class="cinema-bar">
       <div class="yt-rail" aria-hidden="true"><i></i></div>
       <div class="cinema-buttons">
        <button data-demo="toggle" aria-label="暂停演示">${icon('pause')}</button>
        <time>0:00 / 0:08</time><span class="source-size"></span>
        <button data-demo="quality" title="画质" aria-label="切换演示画质" aria-expanded="false">${icon('settings')}<b>1080p</b></button>
       </div>
      </div>
     </div>
     ${reelScenes.slice(1).map(reelBrand).join('')}
    </div>
    <span class="reel-cursor" aria-hidden="true">${icon('mouse-pointer-2')}</span>
   </div>
   <div class="reel-strip">
    <button class="mini-toggle" data-demo="toggle" aria-label="播放演示" title="播放演示">${icon('play')}</button>
    <button data-demo="restart" aria-label="从头重播演示" title="从头重播">${icon('rotate-ccw')}</button>
    <span class="chapter-note">01　打开 YouTube</span>
    <input class="reel-progress" type="range" min="0" max="${REEL_END*10}" step="1" value="0" aria-label="调整场景演示进度">
    <span class="time-code"></span>
   </div>
  </div>
 </section>`
}
