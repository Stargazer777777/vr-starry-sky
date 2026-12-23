// Check the light in the sky independently of the chart symbols and HYG.
import assert from 'node:assert/strict';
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
    const {DEG,multiply,perspective,rotate,skyAt,viewRotation} = await import('/src/sky.js');
    const {nebulae,clusters} = await import('/data/deep-sky.js');
    const canvas = document.createElement('canvas');
    const size = canvas.width = canvas.height = 128;
    const {gl,draw} = await createRenderer(canvas);
    const settings = {exposure:1,stars:0,galaxy:0,twinkle:0,chroma:1,denoise:1,constellations:false};
    const summer = skyAt(Date.parse('2020-07-20T14:00Z'),32,120);
    const winter = skyAt(Date.parse('2025-01-21T11:15Z'),32,120);
    const dawn = skyAt(Date.parse('2026-04-01T21:30Z'),-32,120);
    const center = ([x,y,z]) => viewRotation(Math.atan2(x,-z),Math.atan2(y,Math.hypot(x,z)));
    function render(sky,view,fov,eye=0,options=settings) {
      const {width,height} = canvas;
      const viewport = {x:0,y:0,width,height,pixelRatio:eye ? undefined : 1};
      const projection = perspective(fov*DEG,width/height);
      projection[8] = eye*.125;
      draw({viewport,view,projection,eye:[eye*.032,.85,0]},12,options,sky);
    }
    function read(sky,view,fov,eye=0,options) {
      render(sky,view,fov,eye,options);
      const pixels = new Uint8Array(48*48*4);
      gl.readPixels((size-48)/2-eye*8,(size-48)/2,48,48,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      return pixels;
    }
    function change(actual,bare,half) {
      let lit = 0, dark = 0, peak = 0, total = 0, halo = 0;
      for (let y=24-half;y<24+half;y++) for (let x=24-half;x<24+half;x++) {
        const p = 4*(y*48+x);
        const delta = [0,1,2].map(k=>actual[p+k]-bare[p+k]);
        const light = Math.max(0,...delta);
        if (light>5) lit++;
        if (Math.min(...delta)<-5) dark++;
        peak = Math.max(peak,light);
        total += light;
        if (Math.hypot(x-23.5,y-23.5)>5) halo += light;
      }
      return {lit,dark,peak,total,halo};
    }

    // Place each J2000 direction at 60° in the same dark, empty reference sky.
    // With both the Milky Way and star sprites at zero, only the object itself
    // can emit or absorb light here. Include the dark Coalsack in the check.
    const view = viewRotation(0,60*DEG);
    const night = {...summer,planets:[]};
    const deep = [...nebulae,...clusters].map(o => {
      const stars = multiply(viewRotation(0,-60*DEG),center(o.anchor));
      const fov = Math.max(.08,(o.major ?? 300)/60*2.5);
      const pixels = read({...night,stars},view,fov);
      const empty = read({...night,stars,darkness:0},view,fov);
      return {id:o.id,...change(pixels,empty,24)};
    });
    const planets = [], profiles = [];
    for (const p of winter.planets) {
      const sky = p.id === 'Mercury' ? dawn : winter;
      const target = sky.planets.find(q=>q.id===p.id);
      const view = center(target.direction);
      for (const eye of [0,-1,1]) {
        const bare = read({...sky,planets:[]},view,44,eye);
        const actual = read(sky,view,44,eye);
        planets.push({id:p.id,eye,...change(actual,bare,3)});
      }
      // Match the 1040 px focal length of the stellar photometry test. Measure
      // the area relative to the peak so dimming alone can't pass as focusing.
      const fov = 2*Math.atan(size/2/1040)/DEG;
      const bare = read({...sky,planets:[]},view,fov);
      const single = {...sky,planets:[target]};
      function profile(sharpness) {
        const pixels = read(single,view,fov,0,{...settings,sharpness});
        const {total,peak,halo} = change(pixels,bare,24);
        return {area:total/peak,peak,halo,total};
      }
      profiles.push({id:p.id,soft:profile(0),half:profile(.5),sharp:profile(1),default:profile()});
    }
    // Real orientation and off-axis lenses, no label or star light.
    const double = [];
    for (const id of ['M8','M6','M13']) {
      const o = [...nebulae,...clusters].find(p=>p.id===id);
      const view = center(rotate(summer.stars,...o.anchor));
      for (const eye of [-1,1]) {
        const a = read(summer,view,15,eye);
        const b = read({...summer,darkness:0},view,15,eye);
        double.push({id,eye,...change(a,b,5)});
      }
    }

    const shots = {}, discs = {};
    for (const [id,sky,fov] of [['wide',summer,61],['M8',summer,4],['M42',winter,3.5],
      ['M13',summer,.5],['Jupiter',summer,.08],['Saturn',summer,.08],['Venus',winter,.08]]) {
      canvas.width = id === 'wide' ? 1440 : 960;
      canvas.height = id === 'wide' ? 810 : 800;
      const target = [...nebulae,...clusters,...sky.planets].find(o=>o.id===id);
      const view = target ? center(rotate(sky.stars,...target.anchor)) : viewRotation(-9*DEG,18.5*DEG);
      render(sky,view,fov,0,{...settings,stars:1,galaxy:1});
      shots[id] = canvas.toDataURL().split(',')[1];
      if (target?.radius) {
        render(sky,view,fov);
        const pixels = new Uint8Array(320*320*4);
        gl.readPixels(320,240,320,320,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        const radius = Math.tan(target.radius)*400/Math.tan(fov*DEG/2);
        let face = 0, outer = 0;
        for (let i=0;i<320*320;i++) {
          if (pixels[i*4] < 85) continue;
          const r = Math.hypot(i%320-159.5,Math.floor(i/320)-159.5)/radius;
          if (r<1) face++;
          if (r>1.2 && r<2.3) outer++;
        }
        render(sky,view,fov,0,{...settings,sharpness:0});
        const soft = new Uint8Array(pixels.length);
        gl.readPixels(320,240,320,320,gl.RGBA,gl.UNSIGNED_BYTE,soft);
        discs[id] = {lit:face/(Math.PI*radius*radius),outer,stable:pixels.every((v,i)=>v===soft[i])};
      }
    }
    return {deep,planets,profiles,double,discs,shots,error:gl.getError()};
  });
  const {deep,planets,profiles,double,discs,shots,error} = results;
  assert.equal(error,0);
  assert.equal(deep.length,105);
  assert.deepEqual(deep.filter(o=>(o.id==='C99' ? o.dark : o.lit)<30),[]);
  assert.equal(planets.length,21);
  assert.deepEqual(planets.filter(o=>o.lit<3 || o.peak<22),[]);
  for (const {id,soft,half,sharp,default:initial} of profiles) {
    assert.deepEqual(initial,sharp,id+' default sharpness');
    assert.ok(sharp.area<half.area && half.area<soft.area && sharp.area<.85*soft.area,id+' point area');
    assert.ok(sharp.peak>=.95*soft.peak,id+' central brightness');
    if (soft.halo) assert.ok(sharp.halo<.75*soft.halo,id+' halo');
    else assert.ok(Math.abs(sharp.total/soft.total-1)<.08,id+' faint planet brightness');
  }
  assert.deepEqual(double.filter(o=>o.lit<3),[]);
  assert.ok(discs.Jupiter.lit>.95 && !discs.Jupiter.outer);
  assert.ok(discs.Saturn.outer>100);
  assert.ok(discs.Venus.lit>.3 && discs.Venus.lit<.55);
  for (const [id,disc] of Object.entries(discs)) assert.ok(disc.stable,id+' resolved disc');
  await mkdir('artifacts/rendered',{recursive:true});
  for (const [id,png] of Object.entries(shots)) {
    await writeFile('artifacts/rendered/'+id+'.png',Buffer.from(png,'base64'));
  }
  console.log('105 deep-sky fields, seven planet profiles, off-axis eyes and resolved discs passed.',discs);
} finally {
  await browser.close();
  server.close();
}
