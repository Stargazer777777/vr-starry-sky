// Compare actual pixels at matching orientations. Only the background is
// measured so the photometry of isolated, intentional stars cannot skew it.
import {strict as assert} from 'node:assert';
import {once} from 'node:events';
import {serve} from '../server.mjs';
import {resolve,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {mkdir,writeFile} from 'node:fs/promises';
const {chromium} = await import('playwright').catch(() =>
  import(pathToFileURL(resolve(dirname(process.execPath),'../node_modules/playwright/index.mjs'))));
const server = serve(0);
await once(server,'listening');
const browser = await chromium.launch({channel:'chrome',headless:true,args:['--enable-unsafe-swiftshader']});
const url = 'http://127.0.0.1:'+server.address().port;
await mkdir('artifacts',{recursive:true});
try {
  const page = await browser.newPage({viewport:{width:1456,height:602}});
  await page.goto(url+'/data/OFL.txt');
  const results = await page.evaluate(async ()=>{
    const {createRenderer} = await import('/src/renderer.js');
    const {DEG,eyeHeight,viewRotation,perspective,skyAt} = await import('/src/sky.js');
    const canvas = document.createElement('canvas');
    const width=canvas.width=2064, height=canvas.height=2208;
    const {draw,gl,lightWidth} = await createRenderer(canvas);
    const viewport = {width,height,x:0,y:0};
    const projection=perspective(96*DEG,width/height);
    const eye=[0,eyeHeight,0];
    const w=704, h=480, x0=(width-w)/2, y0=(height-h)/2;
    const sky = skyAt(Date.UTC(2026,6,14,14),32,120);
    const base = {exposure:1,galaxy:1,stars:0,chroma:1,twinkle:0,naked:false};
    const captures = [];
    function pixels(azimuth,altitude,denoise,stars=0,save=false) {
      const view = viewRotation((azimuth-180)*DEG,altitude*DEG);
      draw({projection,view,eye,viewport},12,{...base,denoise,stars},sky);
      const rgba = new Uint8Array(w*h*4);
      gl.readPixels(x0,y0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
      if(save) {
        const snapshot = document.createElement('canvas');
        snapshot.width=w; snapshot.height=h;
        snapshot.getContext('2d').drawImage(canvas,x0,y0,w,h,0,0,w,h);
        captures.push(snapshot);
      }
      const luminance = new Float32Array(w*h);
      for(let i=0;i<w*h;i++) luminance[i]=rgba[4*i]*.2126+rgba[4*i+1]*.7152+rgba[4*i+2]*.0722;
      return luminance;
    }
    function stats(v) {
      let energy=0, mean=0, variance=0, tiles=0;
      for(let j=1;j<h-1;j++) for(let i=1;i<w-1;i++) {
        const index=j*w+i;
        const local=(v[index+1]+v[index-1]+v[index-w]+v[index+w])/4;
        energy+=(v[index]-local)**2;
      }
      for(let y=0;y<h;y+=16) for(let x=0;x<w;x+=16) {
        let sum=0;
        for(let j=0;j<16;j++) for(let i=0;i<16;i++) sum+=v[(y+j)*w+x+i];
        mean+=sum/256;
        variance+=(sum/256)**2;
        tiles++;
      }
      mean/=tiles;
      return {highRms:Math.sqrt(energy/((w-2)*(h-2))),mean,
        structure:Math.sqrt(variance/tiles-mean**2)};
    }
    const samples={};
    for (const [name,az,alt] of [['core',175.62,28.91],['Cygnus',60,54],['outside',280,53]]) {
      const original=stats(pixels(az,alt,0,0,name==='core'));
      const clean=stats(pixels(az,alt,1,0,name==='core'));
      samples[name]={original,clean,reduction:1-clean.highRms/original.highRms};
    }
    // Verify that the static renderer never changes its sky between frames.
    const a=pixels(175.62,28.91,1,1,true);
    const b=pixels(175.62,28.91,1,1);
    let delta=0;
    for(let k=0;k<a.length;k++) delta+=Math.abs(a[k]-b[k]);
    const preview = captures.pop().toDataURL();
    document.body.replaceChildren();
    document.body.style.cssText='margin:0;background:#050c18;color:#edf6ff;display:flex;gap:16px;padding:0 16px;font:16px "Microsoft YaHei",sans-serif';
    for(const [i,shot] of captures.entries()){
      const column = document.createElement('div');
      const label = document.createElement('div');
      label.style.cssText='line-height:68px;font-size:19px;letter-spacing:1px';
      label.textContent=i?'背景降噪  100%':'背景降噪  0%';
      const note = document.createElement('div');
      note.style.cssText='color:#a7bbcf;font-size:14px;line-height:46px';
      note.textContent = i ? '16K 亮度数据 · 保留尘带结构' : '银心区域 · 关闭独立星点 · 相同曝光';
      column.append(label,shot,note);
      document.body.append(column);
    }
    return {samples,delta,lightWidth,preview,error:gl.getError()};
  });
  await page.screenshot({path:'artifacts/denoise.png'});
  await writeFile('artifacts/galactic-core.png',Buffer.from(results.preview.split(',')[1],'base64'));
  delete results.preview;
  await writeFile('artifacts/clarity.json',JSON.stringify(results,null,2));
  console.log(JSON.stringify(results,null,2));
  assert.equal(results.error,0);
  assert.equal(results.lightWidth,16384);
  assert.equal(results.delta,0);
  const {core,Cygnus,outside} = results.samples;
  assert.ok(core.reduction>.50 && Cygnus.reduction>.50 && outside.reduction>.40);
  assert.ok(Math.abs(core.clean.mean/core.original.mean-1)<.12);
  assert.ok(core.clean.structure/core.original.structure>.88);
} finally {
  await browser.close();
  server.close();
}
