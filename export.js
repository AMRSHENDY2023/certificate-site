/* Client-side MP4 export: renders each frame of #stage via SVG foreignObject -> canvas -> WebCodecs H.264 -> mp4-muxer */
(function(){
const FPS=30,DUR=28,W=1080,H=1920;
let CSS=null,IMG={};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function blobToData(b){return new Promise((res,rej)=>{const fr=new FileReader();fr.onload=()=>res(fr.result);fr.onerror=rej;fr.readAsDataURL(b);});}
async function urlToData(u){const r=await fetch(u);if(!r.ok)throw new Error(u);return blobToData(await r.blob());}
function loadScript(src){return new Promise((res,rej)=>{if(window.Mp4Muxer)return res();const s=document.createElement('script');s.src=src;s.onload=res;s.onerror=rej;document.head.appendChild(s);});}

async function prepCSS(){
  if(CSS)return CSS;
  let faces='';
  for(const w of [400,500,600,700,800]){try{faces+=`@font-face{font-family:"Inter";font-weight:${w};font-style:normal;src:url(${await urlToData('fonts/inter-'+w+'.woff2')}) format("woff2")}`;}catch(e){}}
  // only the video-engine rules (everything after the engine marker), keeps each frame light
  let all=[...document.querySelectorAll('style')].map(s=>s.textContent).join('\n');
  const i=all.indexOf('/* ===== video engine ===== */');if(i>=0)all=all.slice(i);
  // Apple devices render the system SF font like the live preview; everywhere else pin the bundled Inter
  const apple=/iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);
  CSS=faces+all.replace(/]]>/g,'')+(apple?'':'#stage{--sf:"Inter",system-ui,sans-serif!important}');
  return CSS;
}
async function inlineImgs(clone){
  for(const im of clone.querySelectorAll('img')){
    const s=im.getAttribute('src');if(!s||s.startsWith('data:'))continue;
    if(!IMG[s]){try{IMG[s]=await urlToData(s);}catch(e){IMG[s]='';}}
    im.setAttribute('src',IMG[s]);
  }
}
const XS=new XMLSerializer();
async function frameSVG(stage,ow,oh){
  const c=stage.cloneNode(true);
  c.style.transform='none';c.style.left='0';c.style.top='0';
  // soft blobs: blur(64px) is the slowest thing to rasterize; a radial gradient looks the same and is ~2x faster
  c.querySelectorAll('.blob').forEach(e=>{const o=stage.querySelector('#'+e.id);if(!o)return;const cs=getComputedStyle(o);
    const col=cs.backgroundColor;e.style.filter='none';e.style.background='radial-gradient(closest-side,'+col+' 15%,transparent 100%)';
    e.style.transform=(cs.transform==='none'?'':cs.transform)+' scale(1.45)';});
  await inlineImgs(c);
  const html=XS.serializeToString(c);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${ow}" height="${oh}" viewBox="0 0 540 960"><foreignObject x="0" y="0" width="540" height="960"><div xmlns="http://www.w3.org/1999/xhtml" style="width:540px;height:960px;position:relative;overflow:hidden"><style><![CDATA[${CSS}]]></style>${html}</div></foreignObject></svg>`;
}
function svgToImg(svg){return new Promise((res,rej)=>{const im=new Image();im.decoding='sync';im.onload=()=>res(im);im.onerror=rej;im.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);});}

function supported(){return typeof window.VideoEncoder==='function'&&typeof window.VideoFrame==='function';}
async function pickConfig(){
  const base={width:W,height:H,bitrate:8e6,framerate:FPS};
  for(const codec of ['avc1.640033','avc1.4d0033','avc1.42003e','avc1.640028']){
    const cfg={...base,codec,avc:{format:'avc'}};
    try{const s=await VideoEncoder.isConfigSupported(cfg);if(s.supported)return cfg;}catch(e){}
  }
  return null;
}

/* main: onProgress(p 0..1, etaSec) ; returns Blob */
async function exportMP4(render,onProgress,isCancelled,opts){opts=opts||{};
  if(!supported())throw new Error('NO_WEBCODECS');
  await loadScript('mux.js?v=1796136775');
  await prepCSS();
  if(document.fonts&&document.fonts.ready)await document.fonts.ready;
  const stage=document.getElementById('stage');
  // calibrate: time a few 1080p frames, drop to 720p on slow devices
  let OW=1080,OH=1920;
  {const cv=document.createElement('canvas');cv.width=OW;cv.height=OH;const x=cv.getContext('2d');
   render(0);await svgToImg(await frameSVG(stage,OW,OH));
   const t0=performance.now();
   for(const t of [6,14,22]){render(t);const im=await svgToImg(await frameSVG(stage,OW,OH));x.drawImage(im,0,0,OW,OH);x.getImageData(0,0,1,1);}
   const per=(performance.now()-t0)/3;if(per>380&&!opts.force1080){OW=720;OH=1280;}}
  let cfg=null;
  for(const codec of ['avc1.640033','avc1.4d0033','avc1.42003e','avc1.640028','avc1.42001f']){
    const c={codec,width:OW,height:OH,bitrate:OW>720?8e6:5e6,framerate:FPS,avc:{format:'avc'}};
    try{if((await VideoEncoder.isConfigSupported(c)).supported){cfg=c;break;}}catch(e){}}
  if(!cfg)throw new Error('NO_CODEC');
  const cv=document.createElement('canvas');cv.width=OW;cv.height=OH;
  const ctx=cv.getContext('2d');
  // music: pre-encoded AAC frames (music.bin + music.json), muxed as-is, no audio encoder needed
  let MUS=null;
  if(!opts.noMusic){try{const [j,bin]=await Promise.all([fetch('music.json?v=1796136775').then(r=>r.json()),fetch('music.bin?v=1796136775').then(r=>r.arrayBuffer())]);MUS={j,bin:new Uint8Array(bin)};}catch(e){MUS=null;}}
  const muxer=new Mp4Muxer.Muxer({target:new Mp4Muxer.ArrayBufferTarget(),video:{codec:'avc',width:OW,height:OH,frameRate:FPS},
    ...(MUS?{audio:{codec:'aac',numberOfChannels:MUS.j.ch,sampleRate:MUS.j.sr}}:{}),fastStart:'in-memory'});
  if(MUS){const asc=new Uint8Array(MUS.j.asc.match(/../g).map(h=>parseInt(h,16)));
    const fd=1024*1e6/MUS.j.sr;let off=0;
    MUS.j.sizes.forEach((sz,k)=>{const t=k*fd;if(t>=DUR*1e6)return;
      muxer.addAudioChunkRaw(MUS.bin.subarray(off,off+sz),'key',Math.round(t),Math.round(fd),k===0?{decoderConfig:{codec:'mp4a.40.2',sampleRate:MUS.j.sr,numberOfChannels:MUS.j.ch,description:asc}}:undefined);off+=sz;});}
  let encErr=null;
  const enc=new VideoEncoder({output:(chunk,meta)=>muxer.addVideoChunk(chunk,meta),error:e=>{encErr=e;}});
  enc.configure(cfg);
  const N=opts.maxFrames||Math.round(DUR*FPS);
  const tStart=performance.now();
  for(let i=0;i<N;i++){
    if(isCancelled&&isCancelled()){try{enc.close();}catch(e){}throw new Error('CANCELLED');}
    if(encErr)throw encErr;
    render(i/FPS);
    const im=await svgToImg(await frameSVG(stage,OW,OH));
    ctx.fillStyle='#ededef';ctx.fillRect(0,0,OW,OH);
    ctx.drawImage(im,0,0,OW,OH);
    const vf=new VideoFrame(cv,{timestamp:Math.round(i*1e6/FPS),duration:Math.round(1e6/FPS)});
    enc.encode(vf,{keyFrame:i%60===0});vf.close();
    while(enc.encodeQueueSize>4)await sleep(4);
    if(i%3===0){const el=(performance.now()-tStart)/1000,p=(i+1)/N;onProgress&&onProgress(p,i>15?el/p-el:null);await sleep(0);}
  }
  await enc.flush();enc.close();
  if(encErr)throw encErr;
  muxer.finalize();
  onProgress&&onProgress(1,0);
  return new Blob([muxer.target.buffer],{type:'video/mp4'});
}

/* ---------- UI ---------- */
function ui(o){ // o: {render, resume, fallback, filename}
  const box=document.createElement('div');box.id='xpo';
  box.innerHTML=`<style>
#xpo{position:fixed;inset:0;z-index:9999;background:rgba(237,237,239,.82);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);display:flex;align-items:center;justify-content:center;font-family:"IBM Plex Sans Arabic",system-ui,sans-serif;direction:rtl;padding:20px}
#xpo .card{width:100%;max-width:380px;background:#fff;border-radius:28px;padding:26px 22px;box-shadow:0 30px 80px rgba(120,60,10,.18);text-align:center}
#xpo h3{margin:0 0 6px;font-size:21px;color:#0b0b0c}#xpo p{margin:0 0 16px;color:#6b6b72;font-size:14px;line-height:1.7}
#xpo .bar{height:12px;border-radius:99px;background:#f1efed;overflow:hidden;margin:6px 0 8px}#xpo .bar i{display:block;height:100%;width:0;background:linear-gradient(90deg,#ff9142,#ff6a0a);border-radius:99px;transition:width .3s}
#xpo .meta{display:flex;justify-content:space-between;font-size:13px;color:#6b6b72;margin-bottom:16px}
#xpo button,#xpo a.b{display:block;width:100%;border:0;border-radius:16px;padding:14px;font:700 16px "IBM Plex Sans Arabic",system-ui,sans-serif;cursor:pointer;margin-top:10px;text-decoration:none;box-sizing:border-box}
#xpo .pri{background:linear-gradient(160deg,#ff9142,#ff6a0a);color:#fff;box-shadow:0 10px 24px rgba(255,106,10,.3)}#xpo .sec{background:#f1efed;color:#0b0b0c}
#xpo video{width:150px;border-radius:18px;margin:0 auto 12px;display:block;box-shadow:0 12px 30px rgba(0,0,0,.15)}
</style><div class="card" id="xpoC"></div>`;
  document.body.appendChild(box);
  const C=box.querySelector('#xpoC');let cancelled=false;
  const close=()=>{box.remove();o.resume&&o.resume();};
  C.innerHTML=`<h3>بنجهّز فيديوك 🎬</h3><p>خلّي الصفحة مفتوحة والشاشة شغالة لحد ما يخلص.</p><div class="bar"><i id="xpoB"></i></div><div class="meta"><span id="xpoP">0%</span><span id="xpoE">بيحسب الوقت…</span></div><button class="sec" id="xpoX">إلغاء</button>`;
  C.querySelector('#xpoX').onclick=()=>{cancelled=true;};
  let wl=null;try{navigator.wakeLock&&navigator.wakeLock.request('screen').then(w=>wl=w).catch(()=>{});}catch(e){}
  const fmt=s=>s==null?'بيحسب الوقت…':(s<60?`فاضل ${Math.ceil(s)} ثانية`:`فاضل ${Math.ceil(s/60)} دقيقة تقريباً`);
  exportMP4(o.render,(p,eta)=>{const b=C.querySelector('#xpoB');if(!b)return;b.style.width=(p*100).toFixed(1)+'%';C.querySelector('#xpoP').textContent=Math.floor(p*100)+'%';C.querySelector('#xpoE').textContent=p>=1?'خلاص!':fmt(eta);},()=>cancelled,{noMusic:!!o.noMusic})
  .then(blob=>{try{wl&&wl.release();}catch(e){}
    const url=URL.createObjectURL(blob);const name=o.filename||'intro-video.mp4';
    const file=new File([blob],name,{type:'video/mp4'});
    const canShare=!!(navigator.canShare&&navigator.canShare({files:[file]}));
    C.innerHTML=`<h3>فيديوك جاهز ✨</h3><video src="${url}" autoplay muted loop playsinline controls></video>
      ${canShare?'<button class="pri" id="xpoS">احفظه في الصور / شاركه</button>':''}
      <a class="b ${canShare?'sec':'pri'}" id="xpoD" href="${url}" download="${name}">تحميل الفيديو (MP4)</a>
      
      <button class="sec" id="xpoX">رجوع</button>`;
    if(canShare)C.querySelector('#xpoS').onclick=()=>navigator.share({files:[file]}).catch(()=>{});
    C.querySelector('#xpoX').onclick=()=>{URL.revokeObjectURL(url);close();};
  })
  .catch(e=>{try{wl&&wl.release();}catch(_){}
    if(String(e&&e.message)==='CANCELLED'){close();return;}
    console.error(e);
    C.innerHTML=`<h3>المتصفح ده مش بيدعم التحميل المباشر</h3><p>جرّب من Chrome أو Safari بآخر تحديث، أو سجّل الشاشة بدل التحميل.</p><button class="pri" id="xpoR">سجّل الشاشة بدل كده</button><button class="sec" id="xpoX">رجوع</button>`;
    C.querySelector('#xpoX').onclick=close;
    C.querySelector('#xpoR').onclick=()=>{box.remove();o.fallback&&o.fallback();};
  });
}
window.IntroExport={exportMP4,supported,ui};
})();
