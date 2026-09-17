// SDF Generator page: state, worker dispatch, previews and wiring.
// The algorithms live in ./lib (DOM-free) and run in ./sdf-worker.js.
import { fieldsToRGBA, shadeCoverage } from './lib/preview.js';
import { setupDrop, initRanges, syncRange, tokenRGB } from '../shared/ui.js';

// ---------- state ----------
// The settings (chan, sign, outSize, spread, pad, thr, zoom) are read from their controls in the wiring below.
const S = { img:null, chan:1, outSize:64, spread:16, pad:0, thr:128, sign:1, sdf:null, outW:0, outH:0, zoom:1.0, genToken:0, worker:null, activeJobId:null };
const $ = id => document.getElementById(id);
const status = t => { $("status").textContent = t; };
const INK = tokenRGB('--ink'); // the test render draws the shape in the UI's text colour

// ---------- pipeline ----------
function ensureWorker() {
  if (S.worker) return S.worker;
  const w = new Worker(new URL('./sdf-worker.js', import.meta.url), { type: 'module' });
  w.onmessage = (e) => {
    const msg = e.data;
    if (msg.jobId !== S.activeJobId) return; // stale job — ignore
    if (msg.type === 'progress') {
      status(`Generating… ${Math.round(msg.done/msg.total*100)}%`);
    } else if (msg.type === 'result') {
      S.sdf = {ch1: msg.o1, ch2: msg.o2, ch3: msg.o3};
      S.outW = msg.ow; S.outH = msg.oh;
      $("fieldStage").classList.add("is-ready"); $("testStage").classList.add("is-ready");
      drawPreview();
      $("dl").disabled = false;
      status(`Done in ${msg.elapsed}s — ${msg.ow}×${msg.oh}, ${S.chan}-channel.`);
      S.activeJobId = null;
    } else if (msg.type === 'error') {
      status("Error: " + msg.message);
      S.activeJobId = null;
    }
  };
  w.onerror = (e) => {
    // A browser without module workers fails here with a syntax error.
    status("Worker error: " + (e.message || "could not start; a current browser is required"));
    S.activeJobId = null;
  };
  return S.worker = w;
}

async function generate() {
  if (!S.img) return;
  S.genToken = (S.genToken|0)+1; // supersede any in-flight generation (§5.7)
  const jobId = 'job-' + S.genToken + '-' + Date.now();
  S.activeJobId = jobId;
  status("Generating…");
  await new Promise(r=>setTimeout(r,20));
  // rasterize input (DOM — stays on main thread)
  const src = S.img;
  const ww = src.width, wh = src.height;
  const cv = document.createElement("canvas"); cv.width=ww; cv.height=wh;
  const cx = cv.getContext("2d",{willReadFrequently:true});
  cx.drawImage(src,0,0,ww,wh);
  const id = cx.getImageData(0,0,ww,wh);
  const rgba = new Uint8Array(id.data.buffer.slice(0)); // copy; transfer the copy
  // cancel any in-flight job, then post the new one (transfer RGBA)
  const worker = ensureWorker();
  worker.postMessage({type:'cancel'});
  worker.postMessage({
    type: 'generate', jobId,
    chan: S.chan, sign: S.sign, spread: S.spread, thr: S.thr, pad: S.pad,
    outSize: S.outSize, ww, wh, rgba: rgba.buffer,
  }, [rgba.buffer]);
}

function drawPreview(){
  const {ch1,ch2,ch3}=S.sdf, ow=S.outW, oh=S.outH;
  // SDF source at output resolution — keep channels separate!
  // MSDF must sample R,G,B independently (bilinear) THEN take median.
  // Collapsing to median before upscaling = just 1-channel rendering.
  const field=new ImageData(fieldsToRGBA(ch1,ch2,ch3,ow*oh,'replicate'),ow,oh);
  const pv=$("pv-sdf"); pv.width=ow; pv.height=oh;
  pv.getContext("2d").putImageData(field,0,0);
  // test render: page-driven canvas size, zoom controls camera distance.
  const tc=$("pv-test");
  const rect=tc.getBoundingClientRect();
  const dpr=Math.min(window.devicePixelRatio||1,2);
  const dw=Math.max(1,Math.round(rect.width*dpr)), dh=Math.max(1,Math.round(rect.width*dpr*oh/ow));
  if(tc.width!==dw||tc.height!==dh){tc.width=dw;tc.height=dh;}
  const t2=tc.getContext("2d");
  t2.imageSmoothingEnabled=true; t2.imageSmoothingQuality="high";
  const tmp=document.createElement("canvas"); tmp.width=ow; tmp.height=oh;
  tmp.getContext("2d").putImageData(field,0,0);
  // Render SDF to display size with zoom (bilinear = GPU texture sampling, per-channel)
  // Zoom 1.0 = fit, >1 = magnify (closer), <1 = minify (farther)
  const zw=S.zoom;
  const sw=ow/zw, sh=oh/zw; // source rect size in SDF pixels
  const sx0=(ow-sw)/2, sy0=(oh-sh)/2; // centered
  const rt=document.createElement("canvas"); rt.width=dw; rt.height=dh;
  const rx=rt.getContext("2d"); rx.imageSmoothingEnabled=true; rx.imageSmoothingQuality="high";
  rx.drawImage(tmp,sx0,sy0,sw,sh,0,0,dw,dh);
  const ri=rx.getImageData(0,0,dw,dh);
  // The actual shader step — must happen post-interpolation.
  shadeCoverage(ri.data,dw,dh,{chan:S.chan,sign:S.sign,ink:INK});
  rx.putImageData(ri,0,0);
  t2.clearRect(0,0,dw,dh);
  t2.drawImage(rt,0,0);
}

function download(){
  const {ch1,ch2,ch3}=S.sdf, ow=S.outW, oh=S.outH;
  const cv=document.createElement("canvas"); cv.width=ow; cv.height=oh;
  cv.getContext("2d").putImageData(new ImageData(fieldsToRGBA(ch1,ch2,ch3,ow*oh,255),ow,oh),0,0);
  const a=document.createElement("a");
  a.download=`sdf-${S.chan}ch-${ow}x${oh}.png`;
  a.href=cv.toDataURL("image/png");
  a.click();
}

function loadFile(f){
  if(!f||!f.type.startsWith("image/")){status("Not an image.");return;}
  const url=URL.createObjectURL(f);
  const im=new Image();
  im.onload=()=>{
    S.img=im;$("gen").disabled=false;status(`${im.width}×${im.height} loaded.`);
    const thumb=$("thumb"); if(thumb.dataset.url)URL.revokeObjectURL(thumb.dataset.url);
    thumb.dataset.url=url; thumb.src=url; $("fileName").textContent=f.name; $("drop").classList.add("has-file");
  };
  im.onerror=()=>{URL.revokeObjectURL(url);status("Could not decode.");};
  im.src=url;
}

// ---------- wiring ----------
initRanges(document, {
  zoom: (v) => `${(v/100).toFixed(2)}×`,
  pad: (v) => v < 0 ? `crop ${-v} px` : `${v} px`,
});

function radios(name, fn){
  for(const r of document.querySelectorAll(`input[name="${name}"]`)){
    if(r.checked) fn(r.value); // the browser may have restored it
    r.addEventListener("change",()=>fn(r.value));
  }
}
radios("chan", v=>{S.chan=+v;});
radios("sign", v=>{S.sign=+v;});
// Padding is in output px, and a crop has to leave something: it stops one
// texel short of half the output size (the pipeline enforces the same limit).
const MAX_CROP = 64;
function setOutSize(){
  S.outSize=+$("size").value;
  const pad=$("pad");
  pad.min=-Math.min(MAX_CROP, S.outSize/2-1); // the browser clamps the value into the new range
  S.pad=+pad.value; syncRange(pad);
}
$("size").addEventListener("change",setOutSize);
$("spread").addEventListener("input",e=>{S.spread=+e.target.value;});
$("zoom").addEventListener("input",e=>{S.zoom=+e.target.value/100; if(S.sdf) drawPreview();});
$("pad").addEventListener("input",e=>{S.pad=+e.target.value;});
$("thr").addEventListener("input",e=>{S.thr=+e.target.value;});
// Start from what the controls hold (the browser may have restored them).
setOutSize(); S.spread=+$("spread").value; S.thr=+$("thr").value; S.zoom=+$("zoom").value/100;
$("gen").addEventListener("click",generate);
$("dl").addEventListener("click",download);

$("file").addEventListener("change",e=>loadFile(e.target.files[0]));
setupDrop($("drop"), loadFile);
