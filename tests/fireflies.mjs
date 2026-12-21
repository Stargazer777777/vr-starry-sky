// Isolate the glow by rendering the same wind, time and eye with it off and on.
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
  const results = await page.evaluate(async () => {
    const {createRenderer} = await import('/src/renderer.js');
    const {DEG,heightForPosture,perspective,viewRotation,skyAt} = await import('/src/sky.js');
    const canvas = document.createElement('canvas');
    const width = canvas.width = 1536, height = canvas.height = 864;
    const {gl,draw} = await createRenderer(canvas);
    const viewport = {x:0,y:0,width,height};
    const projection = perspective(61*DEG,width/height);
    const snapshot = skyAt(Date.UTC(2026,6,14,14),32,120);
    const settings = {exposure:1,stars:1,galaxy:1,chroma:1,twinkle:0};
    const view = viewRotation(-9*DEG,0);
    function sample(time,x,posture='seated') {
      const eye = [x,heightForPosture(posture),0];
      function pixels(fireflies) {
        draw({eye,view,projection,viewport},time,{...settings,fireflies},snapshot);
        const data = new Uint8Array(width*height*4);
        gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,data);
        return data;
      }
      const bare = pixels(false), lit = pixels(true);
      let grass = 0, sky = 0;
      const peaks = [];
      for (let i=0; i<lit.length; i+=4) {
        const green = lit[i+1]-bare[i+1];
        if (green<=1) continue;
        const x = (i/4)%width, y = Math.floor(i/(4*width));
        if (y>=height/2) sky += green;
        else grass += green;
        if (green>65 && green>2*(lit[i+2]-bare[i+2])) {
          const peak = peaks.find(p=>Math.hypot(p.x-x,p.y-y)<10);
          if (!peak) peaks.push({x,y,green});
          else if (green>peak.green) Object.assign(peak,{x,y,green});
        }
      }
      return {grass,sky,peaks};
    }
    const left = sample(1,-.032), right = sample(1,.032);
    // Parallel eyes see nearer lights farther apart on the same scanline.
    const disparities = left.peaks.map(a => {
      const b = right.peaks.find(b=>Math.abs(a.y-b.y)<=2 && a.x-b.x>5 && a.x-b.x<90);
      return b && a.x-b.x;
    }).filter(Boolean);
    const later = sample(1.18,-.032);
    const changes = [];
    for (const a of left.peaks) {
      const b = later.peaks.find(b=>Math.hypot(a.x-b.x,a.y-b.y)<30);
      if (b && Math.hypot(a.x-b.x,a.y-b.y)>1) changes.push(b.green-a.green);
    }
    const low = sample(1,0,'lying');
    // Bypass the depth comparison for a control image with no grass occlusion.
    gl.depthFunc(gl.ALWAYS);
    const unoccluded = sample(1,0,'lying');
    gl.depthFunc(gl.LESS);
    sample(1,0);
    const shot = canvas.toDataURL().split(',')[1];
    return {count:left.peaks.length,sky:left.sky,grass:left.grass,disparities,changes,
      occluded:unoccluded.grass+unoccluded.sky-low.grass-low.sky,shot,error:gl.getError()};
  });
  const {shot,...stats} = results;
  console.log(stats);
  assert.equal(stats.error,0);
  assert.equal(stats.sky,0);
  assert.ok(stats.count>=5 && stats.grass>5000);
  assert.ok(stats.disparities.length>=stats.count*.6 && Math.max(...stats.disparities)>20);
  assert.ok(stats.changes.length>=3);
  assert.ok(Math.min(...stats.changes)<-20 && Math.max(...stats.changes)>20);
  assert.ok(stats.occluded>100);
  await mkdir('artifacts',{recursive:true});
  await writeFile('artifacts/fireflies.png',Buffer.from(shot,'base64'));
} finally {
  await browser.close();
  server.close();
}
