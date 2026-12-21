// Photometric regression on actual WebGL pixels. This tests the display-space
// point profile independently of galaxy structure, terrain and the compositor.
import {strict as assert} from 'node:assert';
import {once} from 'node:events';
import {serve} from '../server.mjs';
import {resolve,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
const {chromium} = await import('playwright').catch(() =>
  import(pathToFileURL(resolve(dirname(process.execPath),'../node_modules/playwright/index.mjs'))));
const server = serve(0);
await once(server,'listening');
const browser = await chromium.launch({channel:'chrome',headless:true,args:['--enable-unsafe-swiftshader']});
try {
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:'+server.address().port+'/data/OFL.txt');
  const measurements = await page.evaluate(async () => {
    const {stars} = await import('/src/shaders.js');
    const {defaultSharpness} = await import('/src/renderer.js');
    const {DEG,starColor,viewRotation,perspective} = await import('/src/sky.js');
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const gl = canvas.getContext('webgl2',{alpha:false,antialias:true});
    gl.disable(gl.DITHER);
    const program = gl.createProgram();
    for (const [i,source] of stars.entries()) {
      const shader = gl.createShader(i ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER);
      gl.shaderSource(shader,source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program,shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const u = name => gl.getUniformLocation(program,name);
    gl.uniform4f(u('viewport'),0,0,64,64);
    gl.uniformMatrix3fv(u('sky'),false,viewRotation(0,0));
    gl.uniformMatrix3fv(u('view'),false,viewRotation(0,60*DEG));
    gl.uniform1f(u('time'),0);
    gl.uniform1f(u('chroma'),1);
    gl.uniform1f(u('gain'),1);
    gl.uniform1f(u('limit'),9);
    gl.uniform1f(u('denoise'),1);
    gl.vertexAttrib3f(0,0,Math.sin(60*DEG),-.5);
    gl.vertexAttrib1f(3,.243);
    const pixels = new Uint8Array(64*64*4);
    function sample(focal, mag, bv, phase, flicker=0, t=0, phaseY=phase) {
      const p = perspective(2*Math.atan(32/focal),1);
      p[8] = -phase/32;
      p[9] = -phaseY/32;
      gl.uniformMatrix4fv(u('projection'),false,p);
      gl.uniform1f(u('twinkle'),flicker);
      gl.uniform1f(u('time'),t);
      gl.vertexAttrib1f(1,mag);
      gl.vertexAttrib3fv(2,starColor(bv));
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.POINTS,0,1);
      gl.readPixels(0,0,64,64,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      let r=0,g=0,b=0, cx=0;
      for(let i=0;i<4096;i++) {
        r += pixels[i*4]; g += pixels[i*4+1]; b += pixels[i*4+2];
        cx += pixels[i*4+1]*(i%64+.5);
      }
      return {r,g,b,total:r+g+b,offset:cx/g-32-phase,center:pixels[(32*64+32)*4+1]};
    }
    const response = [];
    for (const sharpness of [.8,1]) {
      gl.uniform1f(u('sharpness'),sharpness);
      for (const f of [540, 780, 1040, 1290]) {
        for(const mag of [.03,3.2,6.25,7.5]) {
          const results = Array.from({length:13},(_,i)=>sample(f,mag,.3,i/12));
          const total = results.map(r=>r.total);
          response.push({sharpness,f,mag,fluctuation:Math.max(...total)/Math.min(...total)-1,
            drift: Math.max(...results.map(r=>Math.abs(r.offset)))});
        }
      }
    }
    // Scan the horizontal profile at 1/8-pixel intervals by sliding the star
    // across a fixed pixel. Interpolate its full width at half maximum.
    function profile(mag, sharpness) {
      gl.uniform1f(u('sharpness'),sharpness);
      const at = x => sample(1040,mag,.3,.5+x,0,0,.5);
      const {center:peak,total} = at(0);
      let last = peak;
      for (let x=.125;x<=5;x+=.125) {
        const {center} = at(x);
        if (center <= peak/2) {
          const width = 2 * (x-.125*(peak/2-center)/(last-center));
          return {mag,sharpness,width,peak,total,halo:at(6).center};
        }
        last = center;
      }
      throw Error('Missing half-maximum crossing');
    }
    const profiles = [.03,3.2,6.25,7.5].map(mag => ({
      original:profile(mag,0), focused:profile(mag,.8), maximum:profile(mag,1),
    }));
    gl.uniform1f(u('sharpness'),defaultSharpness);
    const vega = sample(1040,.03,-.001,0);
    const antares = sample(1040,1.06,1.865,0);
    const animated = Array.from({length:18},(_,i)=>sample(1040,4,.3,0,1,i/10).total);
    const faint = sample(1040,8.1,.6,.5).total;
    gl.uniform1f(u('denoise'),0);
    const comparison = {
      bright:sample(1040,.03,-.001,0),
      faintRatio:faint/sample(1040,8.1,.6,.5).total,
    };
    return {response,profiles,vega,antares,comparison,flicker:Math.max(...animated)/Math.min(...animated)-1,error:gl.getError()};
  });
  console.table(measurements.response);
  console.table(measurements.profiles.flatMap(p=>Object.values(p)));
  console.log(measurements.vega,measurements.antares,measurements.flicker);
  assert.equal(measurements.error,0);
  for(const row of measurements.response) {
    assert.ok(row.fluctuation < .08, 'subpixel brightness varies more than 8%');
    assert.ok(row.drift < .075,'centroid drift');
  }
  for (const {original,focused,maximum} of measurements.profiles) {
    assert.ok(focused.width < .8*original.width && maximum.width < focused.width, 'star width');
    assert.ok(focused.peak >= original.peak, 'lost centre brightness');
    if (original.mag < 1) {
      assert.ok(focused.halo > 0 && focused.halo < .75*original.halo, 'bright star halo');
    }
    if (original.mag > 6) {
      for (const star of [focused,maximum]) {
        assert.ok(Math.abs(star.total/original.total-1) < .05, 'faint star brightness');
      }
    }
  }
  assert.ok(measurements.vega.b>1.25*measurements.vega.r);
  assert.ok(measurements.antares.r>2.2*measurements.antares.b);
  assert.ok(measurements.flicker>.08 && measurements.flicker<.4);
  assert.deepEqual(measurements.comparison.bright,measurements.vega);
  assert.ok(measurements.comparison.faintRatio>.25 && measurements.comparison.faintRatio<.75);
} finally {
  await browser.close();
  server.close();
}
