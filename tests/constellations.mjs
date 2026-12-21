// Check actual line and name pixels with time, head roll and an off-axis lens.
import {strict as assert} from 'node:assert';
import {once} from 'node:events';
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
    const {constellations} = await import('/data/constellations.js');
    const {DEG,perspective,viewRotation,eyeHeight,rotate,multiply,skyAt,readCatalog} =
      await import('/src/sky.js');
    const {vertices} = readCatalog(await (await fetch('/data/hyg.bin')).arrayBuffer());
    const canvas = document.createElement('canvas');
    const width = canvas.width = 1280, height = canvas.height = 1080;
    const {draw,gl} = await createRenderer(canvas);
    const projection = perspective(59*DEG,width/height);
    projection[8] = .083;
    projection[9] = -.064;
    const cases = [['Sco',22,0],['Cyg',24,35],['Cas',27,-27],['Lyr',22,90],['Lyr',25,-10],['UMi',26,0]];
    return cases.map(([id,hour,roll]) => {
      const {anchor,lines} = constellations.find(c=>c.id===id);
      const snapshot = skyAt(Date.UTC(2026,6,14,hour-8),32,120);
      const sky = snapshot.stars;
      const [x,y,z] = rotate(sky,...anchor);
      const c = Math.cos(roll*DEG), s = Math.sin(roll*DEG);
      const view = multiply([c,s,0,-s,c,0,0,0,1],viewRotation(Math.atan2(x,-z),Math.asin(y)));
      function pixels(on) {
        draw({view,projection,eye:[0,eyeHeight,0],viewport:{x:0,y:0,width,height}},23,
          {exposure:1,stars:1,twinkle:0,chroma:1,denoise:1,naked:true,galaxy:1,constellations:on},snapshot);
        const data = new Uint8Array(width*height*4);
        gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,data);
        return data;
      }
      const bare = pixels(false), chart = pixels(true), after = pixels(false);
      function project(p) {
        const [a,b,d] = rotate(view,...rotate(sky,...p));
        return [(1-projection[8]-projection[0]*a/d)*width/2,(1-projection[9]-projection[5]*b/d)*height/2];
      }
      function changed(px,py,w,h,threshold) {
        let count = 0;
        for (let j=-h;j<=h;j++) for (let i=-w;i<=w;i++) {
          const blue = ((Math.floor(py)+j)*width + Math.floor(px)+i)*4+2;
          if (chart[blue]-bare[blue] > threshold) count++;
        }
        return count;
      }
      let tested = 0, aligned = 0;
      for (const [a,b] of lines) {
        const [x0,y0] = project(vertices.subarray(8*a,8*a+3));
        const [x1,y1] = project(vertices.subarray(8*b,8*b+3));
        for (const t of [.25,.5,.75]) {
          const px = x0+t*(x1-x0), py = y0+t*(y1-y0);
          if (px<2 || py<2 || px>=width-2 || py>=height-2) continue;
          tested++;
          if (changed(px,py,1,1,30)) aligned++;
        }
      }
      const labelPixels = changed(...project(anchor),40,14,80);
      // Overlapping stellar sprites can differ by one quantization step.
      const restored = bare.every((v,i)=>Math.abs(v-after[i])<=1);
      return {id,hour,roll,tested,aligned,labelPixels,restored,error:gl.getError()};
    });
  });
  console.table(results);
  for (const result of results) {
    assert.equal(result.error,0);
    assert.ok(result.tested>5 && result.aligned===result.tested, result.id+' line alignment');
    assert.ok(result.labelPixels>120, result.id+' label');
    assert.ok(result.restored, result.id+' overlay left pixels behind');
  }
} finally {
  await browser.close();
  server.close();
}
