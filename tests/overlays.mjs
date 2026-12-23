// Compare actual WebGL pixels at a catalogue position, including off-axis XR lenses.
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
await mkdir('artifacts',{recursive:true});
try {
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:'+server.address().port+'/data/OFL.txt');
  await page.addStyleTag({url:'/style.css'});
  const results = await page.evaluate(async () => {
    const {createRenderer} = await import('/src/renderer.js');
    const {DEG,perspective,viewRotation,rotate,skyAt} = await import('/src/sky.js');
    const {nebulae,clusters} = await import('/data/deep-sky.js');
    const canvas = document.createElement('canvas');
    const width = canvas.width = 1280, height = canvas.height = 800;
    const {gl,draw} = await createRenderer(canvas);
    const summer = skyAt(Date.parse('2026-07-14T14:00Z'),32,120);
    const winter = skyAt(Date.parse('2025-01-21T11:15Z'),32,120);
    const settings = {exposure:1,stars:1,twinkle:0,chroma:1,denoise:1,galaxy:1};
    const results = [];
    for (const [mode,sky,id,az,alt] of [
      ['nebulae',summer,'M8',171,27],['clusters',summer,'M6',171,27],
      ['planets',winter,'Neptune',244,22],['planets',summer,null,171,27],
    ]) {
      const view = viewRotation((az-180)*DEG,alt*DEG);
      const objects = {nebulae,clusters,planets:sky.planets}[mode];
      const target = objects.find(o=>o.id===id);
      for (const eye of [0,-1,1]) {
        const viewport = {x:0,y:0,width,height,pixelRatio:eye ? undefined : 1};
        const projection = perspective(55*DEG,width/height);
        projection[8] = eye*.085;
        function drawLayer(on) {
          draw({view,projection,viewport,eye:[eye*.032,.85,0]},12,{...settings,
            constellations:on,overlayMode:mode},sky);
          const pixels = new Uint8Array(width*height*4);
          gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
          return pixels;
        }
        const bare = drawLayer(false), chart = drawLayer(true);
        const shot = !eye && target && canvas.toDataURL().split(',')[1];
        const restored = drawLayer(false);
        const same = data => data.every((v,i) => Math.abs(v-bare[i])<=1);
        let marker = 0, label = 0;
        if (target) {
          const [x,y,z] = rotate(view,...rotate(sky.stars,...target.anchor));
          const px = (1-projection[8]-projection[0]*x/z)*width/2;
          const py = (1-projection[5]*y/z)*height/2;
          for (let j=-38;j<=38;j++) for (let i=-46;i<=46;i++) {
            const p = ((Math.floor(py)+j)*width+Math.floor(px)+i)*4;
            if (Math.max(chart[p]-bare[p],chart[p+1]-bare[p+1],chart[p+2]-bare[p+2]) < 55) continue;
            if (Math.hypot(i,j) < 12) marker++;
            if (Math.abs(j)>14) label++;
          }
        }
        results.push({mode,id,eye,marker,label,shot,empty:same(chart),restored:same(restored),error:gl.getError()});
      }
    }
    return results;
  });
  for (const {shot,mode,id,eye,marker,label,empty,restored,error} of results) {
    if (shot) await writeFile('artifacts/'+mode+'.png',Buffer.from(shot,'base64'));
    const tag = mode+' '+(id || 'below horizon')+' eye '+eye;
    assert.equal(error,0,tag);
    assert.ok(restored,tag);
    assert.equal(empty,!id,tag);
    if (id) assert.ok(marker>15 && label>50,tag+' marker '+marker+' label '+label);
  }
  console.table(results.map(({shot,...r}) => r));
} finally {
  await browser.close();
  server.close();
}
