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
await mkdir('artifacts',{recursive:true});
try {
  const page = await browser.newPage({viewport:{width:1536,height:800},geolocation:{latitude:32,longitude:120},
    permissions:['geolocation'],timezoneId:'Asia/Shanghai'});
  await page.clock.setFixedTime(new Date('2026-07-14T14:00:00Z'));
  const failures = [];
  page.on('pageerror',e=>failures.push(e.message));
  page.on('console',m=>{ if(m.type()==='error') failures.push(m.text()); });
  // Exercise real WebGL draw calls and the XR lifecycle against a deterministic
  // stereo test double. No XR runtime or physical-headset timing is emulated.
  const eyeWidth = 2048, eyeHeight = 2192;
  await page.addInitScript(({width,height}) => {
    const touch = (handedness,length) => ({
      handedness,targetRaySpace:{},profiles:['meta-quest-touch-plus'],
      gamepad:{buttons:Array.from({length},()=>({pressed:false})),axes:[0,0,0,0]},
    });
    window.controller = touch('right',7);
    window.leftController = touch('left',8);
    window.aButton = controller.gamepad.buttons[4];
    window.bButton = controller.gamepad.buttons[5];
    class Session extends EventTarget {
      supportedFrameRates = [72,90];
      visibilityState = 'visible';
      inputSources = [leftController,controller];
      space = new EventTarget();
      requestReferenceSpace = async type => {
        if (type !== 'local') throw Error('unexpected space');
        return this.space;
      };
      updateRenderState = state => { this.pending = state; };
      updateTargetFrameRate = async hz => { this.target = hz; };
      requestAnimationFrame = callback => { this.callback = callback; };
      end = async () => { this.dispatchEvent(new Event('end')); };
    }
    class Layer {
      framebuffer = null;
      fixedFoveation = .66;
      constructor(session,gl,init) {
        window.attempts.push(init.framebufferScaleFactor);
        if (window.failAll || (window.failLarge && init.framebufferScaleFactor > 1.4))
          throw new DOMException('Simulated allocation failure','OperationError');
        this.init = init;
        // A short test surface exercises an 8192px framebuffer without a
        // full-height 8K multisample allocation in the software renderer.
        const [base,cap,fullHeight] = window.native8K ? [4096,4096,512] : [1536,width,height];
        this.width = Math.min(cap,Math.round(base*init.framebufferScaleFactor));
        this.height = Math.round(fullHeight*this.width/cap);
        if (gl.canvas.width !== 2*cap) gl.canvas.width = 2*cap;
        if (gl.canvas.height !== fullHeight) gl.canvas.height = fullHeight;
      }
      getViewport(view) {
        return {x:view.eye==='left'?0:this.width,y:0,width:this.width,height:this.height};
      }
    }
    window.attempts = [];
    const xr = new EventTarget();
    xr.isSessionSupported = async mode => mode==='immersive-vr';
    xr.requestSession = async mode => {
      if(mode!=='immersive-vr') throw Error('unexpected mode');
      return window.session = new Session();
    };
    Object.defineProperty(navigator,'xr',{value:xr});
    Object.defineProperty(window,'XRWebGLLayer',{value:Layer});
    WebGL2RenderingContext.prototype.makeXRCompatible = async function(){};
    let time = 0, ray;
    window.advance = ms => {
      time += ms;
      session.dispatchEvent(new Event('visibilitychange'));
    };
    // Aim at the plane from a hand offset down and to the right of the head.
    window.aim = (x,y,pitch=.28) => {
      const c=Math.cos(pitch), s=Math.sin(pitch);
      const dx=.18-(x-600)/800, dy=-.14+(y-416)/800, dz=1.12;
      const n=Math.hypot(dx,dy,dz);
      ray = [1,0,0,0, 0,c,s,0, dx/n,(c*dy-s*dz)/n,(s*dy+c*dz)/n,0,
        .18,.43-.14*c+.2*s,-.14*s-.2*c,1];
    };
    const getPose = space => ray && space === controller.targetRaySpace ? {transform:{matrix:ray}} : null;
    window.trigger = type => {
      const e = new Event(type);
      e.inputSource = controller;
      e.frame = {getPose};
      session.dispatchEvent(e);
    };
    window.pick = (x,y,pitch) => {
      aim(x,y,pitch);
      for (const type of ['selectstart','select','selectend']) trigger(type);
    };
    window.saved = () => JSON.parse(localStorage.getItem('starry-sky.1'));
    window.grip = (handedness,down) => {
      const event = new Event(down ? 'squeezestart' : 'squeezeend');
      event.inputSource = {handedness};
      window.session.dispatchEvent(event);
    };
    window.render = (pitch = .28, offset = 0, asymmetric = false) => {
      const s = Math.sin(pitch), c = Math.cos(pitch);
      const y = .43+offset;
      const pose = {
        transform:{position:{x:0,y,z:0},matrix:[1,0,0,0,0,c,s,0,0,-s,c,0,0,y,0,1]},
        views:[-1,1].map(side=>({
          eye: side===-1?'left':'right',
          projectionMatrix:new Float32Array([.97,0,0,0, 0,.935,0,0,
            asymmetric?.084*side:0,.04,-1.0004668,-1, 0,0,-.0700163,0]),
          transform:{position:{x:side*.032,y,z:0},
            inverse:{matrix:[1,0,0,0,0,c,-s,0,0,s,c,0,-side*.032,-y*c,y*s,1]}},
        })),
      };
      session.renderState = session.pending;
      session.callback(time += 1000/72, {getViewerPose:()=>pose,getPose});
    };
    window.captureEye = () => {
      const canvas = document.createElement('canvas');
      canvas.width=width;
      canvas.height=height;
      canvas.getContext('2d').drawImage(document.querySelector('#world'),0,0);
      return canvas.toDataURL().split(',')[1];
    };
    window.frame = (pitch,offset,asymmetric) => {
      render(pitch,offset,asymmetric);
      const gl = document.querySelector('#world').getContext('webgl2');
      const data = new Uint8Array(width*2*height*4);
      gl.readPixels(0,0,width*2,height,gl.RGBA,gl.UNSIGNED_BYTE,data);
      let skyDiff=0,grassDiff=0, highlights=0, rightHighlights=0, contrast=0;
      for(let j=0;j<height;j+=2) for(let i=0;i<width;i+=2) {
        const left=(j*2*width+i)*4;
        const diff=Math.abs(data[left+1]-data[left+4*width+1]);
        if(j>=height*.84) skyDiff+=diff;
        if(j<height*.27) grassDiff+=diff;
        if(data[left+2]>160) highlights++;
        if(data[left+4*width+2]>160) rightHighlights++;
        if (j>height*.60 && i>0 && i<width-2)
          contrast+=Math.abs(2*data[left+1]-data[left-3]-data[left+5]);
      }
      return {skyDiff,grassDiff,highlights,rightHighlights,contrast,error:gl.getError()};
    };
  },{width:eyeWidth,height:eyeHeight});
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.click('#settings');
  assert.equal(await page.locator('#posture').inputValue(),'seated');
  assert.ok(await page.locator('#fireflies').isChecked());
  await page.locator('#twinkle').fill('0');
  await page.keyboard.press('Escape');
  await page.click('#enter');
  await page.waitForFunction(()=>!!window.session?.callback);
  const hint = await page.evaluate(()=>{render();render();advance(5000);return captureEye();});
  await writeFile('artifacts/vr-menu-hint.png',Buffer.from(hint,'base64'));
  const init = await page.evaluate(()=>({
    rate:session.target, attempts, quality:saved().quality, width:session.renderState.baseLayer.width,
    foveation:session.renderState.baseLayer.fixedFoveation,
  }));
  assert.deepEqual(init,{rate:72,attempts:[1,4/3],quality:'4k',width:2048,foveation:0});
  const level = await page.evaluate(()=>frame(.28));
  console.log('Parallel views',level);
  assert.equal(level.error,0);
  assert.ok(level.highlights>20 && level.grassDiff>10000 && level.skyDiff<12000);
  const turning = await page.evaluate(()=>{
    const axes = controller.gamepad.axes;
    axes[3] = -1;
    const vertical = frame();
    axes[3] = 0;
    axes[2] = 1;
    const right = frame();
    axes[2] = 0;
    const stopped = frame();
    // Turn input is suspended while the panel is open. Picking still
    // uses the tracked hand and head after a virtual turn.
    bButton.pressed = true;
    axes[2] = 1;
    render();
    bButton.pressed = false;
    render();
    axes[2] = 0;
    pick(1050,780);
    const closed = frame();
    axes[2] = -1;
    const back = frame();
    axes[2] = 0;
    return {vertical,right,stopped,closed,back};
  });
  assert.equal(turning.vertical.contrast,level.contrast);
  assert.notEqual(turning.right.contrast,level.contrast);
  assert.ok(turning.right.skyDiff<12000 && turning.right.grassDiff>10000);
  assert.equal(turning.stopped.contrast,turning.right.contrast);
  assert.equal(turning.closed.contrast,turning.right.contrast);
  assert.equal(turning.back.contrast,level.contrast);
  const held = await page.evaluate(()=>{
    grip('left',true);
    grip('right',true);
    const held = frame(.28);
    grip('right',false);
    grip('left',false);
    return held;
  });
  assert.equal(held.contrast,level.contrast);
  assert.equal(held.highlights,level.highlights);
  const otherButtons = await page.evaluate(()=>{
    // X, Y and the old left Menu shortcut must not affect the sky or panel.
    const ignored = [leftController.gamepad.buttons[4],
      leftController.gamepad.buttons[5],leftController.gamepad.buttons[7]];
    for (const button of ignored) button.pressed = true;
    const stats = frame(.28);
    for (const button of ignored) button.pressed = false;
    render();
    trigger('select');
    const afterTrigger = frame(.28);
    return {stats,afterTrigger};
  });
  assert.equal(otherButtons.stats.highlights,level.highlights);
  assert.equal(otherButtons.afterTrigger.highlights,level.highlights);
  const overlay = await page.evaluate(()=>{
    aButton.pressed = true;
    const first = frame(.28);
    const shot = captureEye();
    const held = frame(.28);
    const on = saved();
    aButton.pressed = false;
    const offAxis = frame(.28,0,true);
    aButton.value = 1;
    const restored = frame(.28);
    aButton.value = 0;
    render();
    return {first,shot,held,on,offAxis,restored,off:saved()};
  });
  await writeFile('artifacts/vr-constellations.png',Buffer.from(overlay.shot,'base64'));
  console.log('Constellations in both eyes',overlay.first);
  assert.equal(overlay.on.constellations,true);
  assert.deepEqual(overlay.off,{...overlay.on,constellations:false});
  assert.equal(overlay.first.error,0);
  assert.ok(overlay.first.highlights>level.highlights+100);
  assert.ok(overlay.first.rightHighlights>level.rightHighlights+100);
  assert.equal(overlay.first.highlights,overlay.held.highlights);
  assert.equal(overlay.first.contrast,overlay.held.contrast);
  assert.ok(overlay.first.skyDiff<12000);
  assert.ok(overlay.offAxis.highlights>level.highlights+100 && overlay.offAxis.rightHighlights>level.rightHighlights+100);
  assert.equal(overlay.restored.highlights,level.highlights);
  assert.equal(overlay.restored.contrast,level.contrast);
  const menu = await page.evaluate(()=>{
    aim(1120,164);
    bButton.pressed = true;
    render();
    // A held B must not close the menu on the next frame.
    const stats = frame(.28,0,true);
    return {stats,shot:captureEye(),defaultNoise:saved().denoise};
  });
  await writeFile('artifacts/vr-settings.png',Buffer.from(menu.shot,'base64'));
  console.log('Panel in both eyes',menu.stats);
  assert.equal(menu.stats.error,0);
  assert.equal(menu.defaultNoise,1);
  assert.ok(menu.stats.highlights>level.highlights+5000 && menu.stats.rightHighlights>level.rightHighlights+5000);
  const location = await page.evaluate(()=>{
    pick(750,59);
    render();
    const shot = captureEye();
    // The first digit replaces the field. Enter 74°W, 40°N.
    pick(720,426);
    pick(720,310);
    pick(720,542);
    pick(410,214);
    pick(720,310);
    pick(898,542);
    pick(411,360);
    render();
    const site = JSON.parse(localStorage.getItem('starry-sky.site'));
    pick(750,59);
    render();
    pick(119,360);
    return {shot,site};
  });
  await writeFile('artifacts/vr-location.png',Buffer.from(location.shot,'base64'));
  assert.deepEqual(location.site,{latitude:40,longitude:-74});
  await page.waitForFunction(()=>document.getElementById('geoStatus').textContent==='设备定位');
  assert.equal(await page.locator('#longitude').inputValue(),'120');
  await page.evaluate(()=>{
    render();
    pick(1050,780);
    render();
  });
  const toggles = await page.evaluate(()=>{
    aButton.pressed = true;
    render();
    const shortcut = saved().constellations;
    aButton.pressed = false;
    render();
    pick(836,340);
    pick(836,408);
    const hidden = saved().flatHorizon;
    pick(836,408);
    pick(1090,408);
    const off = saved().fireflies;
    pick(1090,408);
    return {shortcut,afterPick:saved().constellations,off,on:saved().fireflies,hidden};
  });
  assert.deepEqual(toggles,{shortcut:true,afterPick:false,off:false,on:true,hidden:true});
  const shower = await page.evaluate(()=>{
    const initial = saved();
    pick(836,278);
    const enabled = saved();
    pick(1050,780);
    bButton.pressed = false;
    // Reproducible fireball near the centre of both eye buffers.
    const random = Math.random;
    let seed = 402;
    Math.random = () => ((seed=Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
    render();
    Math.random = random;
    advance(4309);
    const peak = frame(.28);
    const shot = captureEye();
    bButton.pressed = true;
    render();
    pick(836,278);
    pick(1050,780);
    bButton.pressed = false;
    const off = frame(.28);
    bButton.pressed = true;
    render();
    return {initial,enabled,peak,shot,off,restored:saved()};
  });
  await writeFile('artifacts/vr-meteors.png',Buffer.from(shower.shot,'base64'));
  assert.equal(shower.initial.meteors,false);
  assert.deepEqual(shower.enabled,{...shower.initial,meteors:true});
  assert.deepEqual(shower.restored,shower.initial);
  assert.equal(shower.peak.error,0);
  assert.ok(shower.peak.highlights > level.highlights+40);
  assert.ok(shower.peak.rightHighlights > level.rightHighlights+40);
  assert.equal(shower.off.highlights,level.highlights);
  assert.equal(shower.off.rightHighlights,level.rightHighlights);
  const focus = await page.evaluate(()=>{
    const initial = saved();
    bButton.pressed = false;
    pick(60,445); // Left end of the star sharpness track.
    pick(1050,780);
    const soft = frame(.28);
    const changed = saved();
    bButton.pressed = true;
    render();
    aim(60,445);
    trigger('selectstart');
    aim(550,445);
    render();
    trigger('selectend');
    return {initial,soft,changed,restored:saved()};
  });
  assert.equal(focus.initial.sharpness,1);
  assert.equal(focus.initial.sound,true);
  assert.deepEqual(focus.changed,{...focus.initial,sharpness:0});
  assert.deepEqual(focus.restored,focus.initial);
  assert.equal(focus.soft.error,0);
  assert.notEqual(focus.soft.contrast,level.contrast);
  assert.ok(focus.soft.skyDiff<12000);
  const comparison = await page.evaluate(()=>{
    bButton.pressed = false;
    controller.gamepad.axes[2] = -1;
    render(.35);
    pick(1090,160); // The world-space target stays put when the head turns.
    pick(1050,780);
    controller.gamepad.axes[2] = 0;
    const unfiltered = frame(.28);
    grip('right',true);
    const squeezed = frame(.28);
    grip('right',false);
    return {unfiltered,squeezed,settings:saved()};
  });
  assert.equal(comparison.settings.denoise,0);
  assert.equal(comparison.settings.stars,1);
  assert.ok(comparison.unfiltered.contrast > 1.2*level.contrast);
  assert.equal(comparison.unfiltered.contrast,comparison.squeezed.contrast);
  assert.equal(comparison.squeezed.error,0);
  const top = await page.evaluate(()=>frame(Math.PI/2, .05, true));
  assert.equal(top.error,0);
  assert.ok(top.highlights>10);
  const lying = await page.evaluate(()=>{
    const pitch = Math.PI/2;
    bButton.pressed = true;
    render(pitch);
    bButton.pressed = false;
    render(pitch);
    pick(895,208,pitch);
    const half = saved().denoise;
    pick(1090,162,pitch);
    pick(452,445,pitch);
    pick(836,278,pitch);
    bButton.pressed = true;
    const closed = frame(pitch);
    bButton.pressed = false;
    return {half,closed};
  });
  assert.equal(lying.half,.5);
  assert.ok(lying.closed.highlights<menu.stats.highlights/2);
  const resetTime = await page.evaluate(()=>{
    leftController.gamepad.axes[2] = 1;
    render();
    const preview = frame();
    leftController.gamepad.buttons[3].pressed = true;
    render();
    leftController.gamepad.buttons[3].pressed = false;
    render();
    leftController.gamepad.axes[2] = 0;
    render();
    return preview.error;
  });
  assert.equal(resetTime,0);
  await page.evaluate(()=>trigger('select'));
  await page.evaluate(()=>frame(.25,.05,true));
  await page.evaluate(()=>session.end());
  await page.waitForFunction(()=>!document.querySelector('#enter').disabled);
  assert.equal(await page.locator('#mode').textContent(),'实时');
  assert.equal(await page.locator('#hour').textContent(),'22:00');
  assert.match(await page.locator('#xr-details').textContent(),/4K.*1\.33×.*2048 × 2192.*72\.0/);
  assert.equal(await page.locator('#denoiseSwitch').getAttribute('aria-checked'),'false');
  assert.equal(await page.locator('#sharpness').inputValue(),'80');
  assert.ok(await page.locator('#meteors').isChecked());
  await page.reload();
  await page.waitForSelector('.ready');
  assert.equal(await page.locator('#denoise').inputValue(),'0');
  assert.equal(await page.locator('#sharpness').inputValue(),'80');
  await page.click('#settings');
  await page.selectOption('#posture','seated');
  await page.selectOption('#quality','8k');
  await page.keyboard.press('Escape');
  await page.evaluate(()=>{window.failLarge=true;});
  await page.click('#enter');
  await page.waitForFunction(()=>!!window.session?.callback);
  await page.evaluate(()=>render(0));
  assert.deepEqual(await page.evaluate(()=>attempts),[1,8/3,4/3]);
  assert.equal(await page.locator('#quality').inputValue(),'4k');
  const seated = await page.evaluate(()=>frame(0));
  assert.ok(seated.highlights>10);
  assert.equal(seated.error,0);
  const changes = await page.evaluate(()=>{
    bButton.value = 1;
    render();
    bButton.value = 0;
    render();
    pick(1090,162);
    const enabled = saved().denoise;
    aim(60,208);
    trigger('selectstart');
    aim(305,298);
    render();
    trigger('select');
    trigger('selectend');
    pick(1090,278);
    pick(836,340);
    pick(1090,408);
    pick(775,536);
    pick(1060,656);
    render();
    render();
    const layer = session.renderState.baseLayer;
    return {enabled,state:saved(),scale:layer.init.framebufferScaleFactor,width:layer.width,
      antialias:layer.init.antialias,foveation:layer.fixedFoveation};
  });
  assert.equal(changes.enabled,.5);
  assert.equal(changes.state.hour,undefined);
  assert.equal(changes.state.naked,true);
  assert.equal(changes.state.meteors,true);
  assert.equal(changes.state.fireflies,false);
  assert.equal(await page.locator('#fireflies').isChecked(),false);
  assert.equal(changes.state.constellations,true);
  assert.equal(changes.state.posture,'lying');
  assert.equal(changes.state.quality,'2k');
  assert.equal(changes.scale,2/3);
  assert.equal(changes.width,1024);
  assert.equal(changes.antialias,false);
  assert.equal(changes.foveation,.45);
  assert.equal(changes.state.sound,true);
  await page.evaluate(()=>pick(1080,356));
  assert.equal(await page.locator('#sound').getAttribute('aria-pressed'),'false');
  assert.equal(await page.evaluate(()=>saved().sound),false);
  await page.evaluate(()=>pick(1080,356));
  assert.equal(await page.locator('#sound').getAttribute('aria-pressed'),'true');
  await page.evaluate(()=>pick(1080,356));
  const restore = await page.evaluate(()=>{
    window.failAll = true;
    pick(730,656);
    render();
    const kept = saved().quality;
    window.failAll = false;
    window.failLarge = false;
    const before = attempts.length;
    pick(730,656);
    render();
    render();
    render();
    const capped = {quality:saved().quality, attempts:attempts.slice(before), width:session.renderState.baseLayer.width};
    pick(143,780);
    render();
    render();
    pick(1120,56);
    const closed = frame(.28);
    // No right B exposed, even though the left controller still has Y and Menu.
    controller.gamepad.buttons.length = 5;
    session.dispatchEvent(new Event('inputsourceschange'));
    pick(1090,162);
    render();
    pick(1090,162);
    const fallbackNoise = saved().denoise;
    pick(143,780);
    pick(1050,780);
    controller.hand = {};
    session.inputSources = [controller];
    session.dispatchEvent(new Event('inputsourceschange'));
    pick(1090,162);
    render();
    pick(1090,162);
    const handNoise = saved().denoise;
    pick(143,780);
    pick(1050,780);
    return {kept,capped,fallbackNoise,handNoise,closed,state:saved()};
  });
  assert.equal(restore.kept,'2k');
  assert.deepEqual(restore.capped,{quality:'8k',attempts:[8/3],width:2048});
  assert.equal(restore.state.quality,'4k');
  assert.equal(restore.state.posture,'seated');
  assert.equal(restore.state.fireflies,true);
  assert.equal(restore.state.naked,false);
  assert.equal(restore.state.constellations,false);
  assert.equal(restore.state.meteors,false);
  assert.equal(restore.state.hour,undefined);
  assert.equal(restore.state.denoise,1);
  assert.equal(restore.state.sharpness,1);
  assert.equal(restore.state.sound,true);
  assert.equal(await page.locator('#sound').getAttribute('aria-pressed'),'true');
  assert.equal(restore.fallbackNoise,0);
  assert.equal(restore.handNoise,0);
  assert.ok(restore.closed.highlights<menu.stats.highlights/2);
  assert.equal(restore.closed.error,0);
  await page.evaluate(()=>session.end());
  assert.match(await page.locator('#xr-details').textContent(),/4K.*1\.33×.*2048 × 2192/);
  await page.waitForFunction(()=>document.querySelector('#world').width===innerWidth);
  assert.deepEqual(failures,[]);
  await page.reload();
  await page.waitForSelector('.ready');
  assert.equal(await page.locator('#denoise').inputValue(),'100');
  assert.match(await page.locator('#xr-details').textContent(),/4K.*1\.33×.*2048 × 2192/);
  await page.click('#settings');
  await page.selectOption('#quality','8k');
  await page.keyboard.press('Escape');
  await page.evaluate(()=>{window.native8K = true;});
  await page.click('#enter');
  await page.waitForFunction(()=>!!window.session?.callback);
  const native = await page.evaluate(()=>{
    render();
    render();
    const gl = document.querySelector('#world').getContext('webgl2');
    return {attempts, width:gl.drawingBufferWidth, error:gl.getError()};
  });
  assert.deepEqual(native,{attempts:[1],width:8192,error:0});
  await page.evaluate(()=>session.end());
  assert.match(await page.locator('#xr-details').textContent(),/8K.*1×.*4096 × 512/);
  assert.deepEqual(failures,[]);
  console.log('Stereo, A overlay, B menu, X/Y/Menu and grip isolation, trigger fallback, hand input, re-entry, quality switch and memory fallback passed.');
} finally {
  await browser.close();
  server.close();
}
