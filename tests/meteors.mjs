// Measure actual WebGL output for a repeatable shower. Keep the wind-blown
// grass outside the sample and stop stellar twinkle to isolate the trails.
import {strict as assert} from 'node:assert';
import {once} from 'node:events';
import {mkdir,writeFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {serve} from '../server.mjs';

const {chromium} = await import('playwright').catch(() =>
  import(pathToFileURL(resolve(dirname(process.execPath),'../node_modules/playwright/index.mjs'))));
const server = serve(0);
await once(server,'listening');
const browser = await chromium.launch({channel:'chrome',headless:true,args:['--enable-unsafe-swiftshader']});
try {
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:'+server.address().port+'/data/OFL.txt');
  await page.addStyleTag({url:'/style.css'});
  const results = await page.evaluate(async () => {
    const {createRenderer} = await import('/src/renderer.js');
    const {DEG,eyeHeight,perspective,viewRotation,skyAt} = await import('/src/sky.js');
    const canvas = document.createElement('canvas');
    const width = canvas.width = 1536, height = canvas.height = 864;
    const {gl,draw} = await createRenderer(canvas);
    const projection = perspective(61*DEG,width/height);
    const camera = {projection,view:viewRotation(-9*DEG,18.5*DEG),eye:[0,eyeHeight,0],
      viewport:{x:0,y:0,width,height}};
    const sky = skyAt(Date.UTC(2026,6,14,14),32,120);
    const options = {exposure:1,galaxy:1,stars:1,chroma:1,twinkle:0,denoise:1};
    function pixels(t, meteors=true, shift=0) {
      projection[8] = 2*shift/width;
      draw(camera,t,{...options,meteors},sky);
      const data = new Uint8Array(width*500*4);
      gl.readPixels(0,height-500,width,500,gl.RGBA,gl.UNSIGNED_BYTE,data);
      return data;
    }
    const bare = pixels(0,false);
    function added(data, shift=0) {
      const light = new Uint16Array(width*500);
      for (let i=0; i<light.length; i++) {
        if (i%width<shift) continue;
        let sum = 0;
        for (let c=0; c<3; c++) sum += data[4*(i-shift)+c]-bare[4*i+c];
        if (sum>9) light[i] = sum;
      }
      return light;
    }
    const energy = data => data.reduce((sum,v)=>sum+v,0);
    let seed = 14;
    Math.random = () => ((seed=Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
    pixels(0);
    const ordinary = energy(added(pixels(.47)));
    const faint = energy(added(pixels(1.05)));
    const peak = added(pixels(4.876));
    const shot = canvas.toDataURL().split(',')[1];
    // An off-axis lens shifts the very same event by 48 pixels.
    const other = added(pixels(4.876,true,48),48);
    const mismatch = peak.reduce((sum,v,i)=>sum+Math.abs(v-other[i]),0)/energy(peak);
    const train = energy(added(pixels(5.8)));
    const off = energy(added(pixels(5.8,false)));
    const restart = energy(added(pixels(5.8)));
    return {ordinary,faint,peak:energy(peak),mismatch,train,off,restart,shot,error:gl.getError()};
  });
  const {shot,...stats} = results;
  console.table(stats);
  assert.equal(stats.error,0);
  assert.ok(stats.faint>500 && stats.ordinary>2*stats.faint && stats.peak>5*stats.ordinary);
  assert.ok(stats.mismatch<.02);
  assert.ok(stats.train>0 && stats.train<stats.peak*.25);
  assert.equal(stats.off,0);
  assert.equal(stats.restart,0);
  await mkdir('artifacts',{recursive:true});
  await writeFile('artifacts/meteors.png',Buffer.from(shot,'base64'));
} finally {
  await browser.close();
  server.close();
}
