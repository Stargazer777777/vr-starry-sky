import {serve} from '../server.mjs';
import {mkdir} from 'node:fs/promises';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
import {resolve, dirname} from 'node:path';
import assert from 'node:assert/strict';

const {chromium} = await import('playwright').catch(() =>
  import(pathToFileURL(resolve(dirname(process.execPath),'../node_modules/playwright/index.mjs'))));
const server = serve(0);
await once(server,'listening');
const url = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({channel:'chrome', headless:true, args:['--enable-unsafe-swiftshader']});
await mkdir('artifacts',{recursive:true});
try {
  const site = {geolocation:{latitude:32,longitude:120},permissions:['geolocation'],timezoneId:'Asia/Shanghai'};
  const page = await browser.newPage({...site,viewport:{width:1536,height:864}});
  await page.clock.setFixedTime(new Date('2026-07-14T14:00:00Z'));
  await page.addInitScript(()=>{
    window.audioContexts = [];
    window.AudioContext = class extends AudioContext {
      constructor(...args) {
        super(...args);
        audioContexts.push(this);
      }
    };
  });
  const errors = [];
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text());
    if (['error','warning'].includes(msg.type())) console.log(msg.text());
  });
  page.on('pageerror', error => {errors.push(error.message); console.log(error);});
  await page.goto(url);
  await page.waitForSelector('.ready',{timeout:12000});
  async function shot(name) {
    await page.waitForTimeout(550);
    await page.screenshot({path:'artifacts/'+name+'.png',timeout:30000});
    console.log('saved', name);
  }
  await shot('summer');
  if (!process.argv.includes('--quick')) {
    await page.waitForFunction(()=>document.querySelector('#offline').textContent.includes('已缓存'));
    const sound = page.locator('#sound');
    assert.equal(await sound.getAttribute('aria-pressed'),'true');
    assert.equal(await sound.getAttribute('aria-label'),'关闭自然声');
    assert.equal(await page.evaluate(()=>audioContexts.length),1);
    await page.click('#settings');
    await page.waitForFunction(()=>audioContexts[0].state==='running' && audioContexts[0].currentTime>0);
    const quality = page.locator('#quality');
    assert.deepEqual(await quality.locator('option').allTextContents(),['8K','4K','2K']);
    assert.equal(await quality.inputValue(),'4k');
    const posture = page.locator('#posture');
    const fireflies = page.getByRole('checkbox',{name:'萤火虫'});
    assert.equal(await posture.inputValue(),'seated');
    assert.ok(await fireflies.isChecked());
    assert.equal(await page.locator('#sharpness').inputValue(),'100');
    const overlay = page.locator('#constellations');
    const overlayMode = page.locator('#overlayMode');
    assert.deepEqual(await overlayMode.locator('option').allTextContents(),['星座','星云','星团','行星']);
    assert.equal(await overlayMode.inputValue(),'constellations');
    const meteors = page.getByRole('checkbox',{name:'流星雨'});
    assert.equal(await meteors.isChecked(),false);
    assert.equal(await overlay.isChecked(),false);
    assert.equal(await page.locator('#denoise').inputValue(),'100');
    assert.equal(await page.locator('#denoiseSwitch').getAttribute('aria-checked'),'true');
    assert.match(await page.locator('#map-detail').textContent(),/16K/);
    await shot('controls');
    await page.locator('#denoise').fill('38');
    await page.click('#denoiseSwitch');
    assert.equal(await page.locator('#denoise').inputValue(),'0');
    assert.equal(await page.locator('#denoiseSwitch').getAttribute('aria-checked'),'false');
    await page.locator('#chroma').fill('0');
    await page.locator('#sharpness').fill('0');
    await page.locator('#twinkle').fill('0');
    await page.locator('#naked').check();
    await overlayMode.selectOption('clusters');
    assert.equal(await overlay.isChecked(),false);
    await overlay.check();
    await meteors.check();
    await fireflies.uncheck();
    await posture.selectOption('lying');
    await quality.scrollIntoViewIfNeeded();
    await shot('resolution');
    await page.setViewportSize({width:2560,height:1440});
    const previewSize = () => page.locator('#world').evaluate(c=>[c.width,c.height]);
    await page.waitForFunction(()=>document.querySelector('#world').width===2560);
    await quality.selectOption('2k');
    assert.deepEqual(await previewSize(),[2048,1152]);
    await quality.selectOption('8k');
    assert.deepEqual(await previewSize(),[2560,1440]);
    await quality.selectOption('2k');
    await page.setViewportSize({width:1536,height:864});
    await page.locator('#time').fill('60');
    assert.equal(await page.locator('#hour').textContent(),'01:00');
    assert.equal(await page.locator('#mode').textContent(),'预览');
    await page.keyboard.press('Escape');
    await sound.click();
    assert.equal(await sound.getAttribute('aria-pressed'),'false');
    await page.waitForFunction(()=>audioContexts[0].state==='closed');
    await page.reload();
    await page.waitForSelector('.ready');
    assert.equal(await page.locator('#mode').textContent(),'实时');
    assert.equal(await page.locator('#hour').textContent(),'22:00');
    await page.click('#settings');
    assert.equal(await sound.getAttribute('aria-pressed'),'false');
    assert.equal(await page.evaluate(()=>audioContexts.length),0);
    assert.equal(await page.locator('#chroma').inputValue(),'0');
    assert.equal(await page.locator('#sharpness').inputValue(),'0');
    assert.equal(await page.locator('#denoise').inputValue(),'0');
    assert.equal(await page.locator('#denoiseSwitch').getAttribute('aria-checked'),'false');
    await page.click('#denoiseSwitch');
    assert.equal(await page.locator('#denoise').inputValue(),'38');
    assert.ok(await page.locator('#naked').isChecked());
    assert.ok(await overlay.isChecked());
    assert.equal(await overlayMode.inputValue(),'clusters');
    assert.ok(await meteors.isChecked());
    assert.equal(await fireflies.isChecked(),false);
    assert.equal(await posture.inputValue(),'lying');
    assert.equal(await quality.inputValue(),'2k');
    await page.locator('#denoise').fill('0');
    assert.equal(await page.locator('#denoiseSwitch').getAttribute('aria-checked'),'false');
    await page.click('#resetAll');
    assert.equal(await quality.inputValue(),'4k');
    assert.equal(await posture.inputValue(),'seated');
    assert.ok(await fireflies.isChecked());
    assert.equal(await overlay.isChecked(),false);
    assert.equal(await overlayMode.inputValue(),'constellations');
    assert.equal(await meteors.isChecked(),false);
    assert.equal(await page.locator('#sharpness').inputValue(),'100');
    assert.equal(await sound.getAttribute('aria-pressed'),'true');
    await page.waitForFunction(()=>audioContexts[0]?.state==='running');
    assert.equal(await page.locator('#hour').textContent(),'22:00');
    assert.equal(await page.locator('#denoise').inputValue(),'100');
    assert.equal(await page.locator('#denoiseSwitch').getAttribute('aria-checked'),'true');
    await page.keyboard.press('Escape');
    await sound.click();
    assert.equal(await sound.getAttribute('aria-pressed'),'false');
    await sound.click();
    assert.equal(await sound.getAttribute('aria-pressed'),'true');
    await page.waitForFunction(()=>audioContexts[1]?.state==='running');
    await page.mouse.wheel(0,-300);
    await page.keyboard.press('r');
    await page.click('#clean');
    await page.waitForTimeout(2600);
    await shot('south');
    await page.keyboard.down('a');
    await page.keyboard.down('a');
    await page.keyboard.up('a');
    assert.ok(await overlay.isChecked());
    await shot('constellations');
    await page.mouse.move(740,400);
    await page.mouse.down();
    await page.mouse.move(2040,910);
    await page.mouse.up();
    await shot('summer-triangle');
    await page.keyboard.press('a');
    assert.equal(await overlay.isChecked(),false);
    await page.keyboard.press('r');
    await page.mouse.move(740,400);
    await page.mouse.down();
    await page.mouse.move(740,1550);
    await page.mouse.up();
    await shot('zenith');
    await page.keyboard.press('h');
    await page.click('#settings');
    await page.locator('#date').fill('2026-07-15');
    await page.locator('#time').fill('0');
    await page.keyboard.press('Escape');
    await page.keyboard.press('h');
    await page.waitForTimeout(2600);
    await shot('midnight');
    await page.keyboard.press('h');
    // In this preview Jupiter sits at (564,252). Pick the reticle, hide
    // the chart, then move time far enough for an untracked disc to exit.
    await page.click('#settings');
    await page.locator('#date').fill('2020-07-20');
    await page.locator('#time').fill('1320');
    await overlayMode.selectOption('planets');
    await overlay.check();
    await page.keyboard.press('Escape');
    await page.keyboard.press('r');
    await page.mouse.click(564,252);
    await page.keyboard.press('a');
    assert.equal(await overlay.isChecked(),false);
    const discCentered = () => page.waitForFunction(() => {
      const canvas = document.querySelector('#world'), gl = canvas.getContext('webgl2');
      const pixels = new Uint8Array(80*80*4);
      gl.readPixels(canvas.width/2-40,canvas.height/2-40,80,80,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      let bright = 0;
      for (let i=0;i<pixels.length;i+=4) if (pixels[i]>140) bright++;
      return bright>5500;
    },null,{timeout:6000});
    await discCentered();
    await page.click('#settings');
    await page.locator('#time').fill('1380');
    await page.keyboard.press('Escape');
    await discCentered();
    await shot('tracked-jupiter');
    await page.click('#settings');
    await page.click('#resetAll');
    await page.keyboard.press('Escape');
    await page.keyboard.press('h');
    await page.waitForTimeout(2600);
    await page.keyboard.press('r');
    await page.mouse.move(300,500);
    await page.mouse.down();
    await page.mouse.move(2450,320);
    await page.mouse.up();
    await shot('north');
    await page.keyboard.press('r');
    await page.mouse.move(700,500);
    await page.mouse.down();
    await page.mouse.move(700,-1100);
    await page.mouse.up();
    await shot('ground');
    await page.keyboard.press('r');
    await page.keyboard.press('h');
    await page.setViewportSize({width:390,height:844});
    await page.keyboard.press('r');
    await shot('mobile');
    await page.click('#enter');
    await page.waitForSelector('#help[open]');
    await page.click('#preview');
    assert.ok(await page.locator('body').evaluate(e=>e.classList.contains('clean')));
    await page.mouse.click(220,310);
    assert.equal(await page.locator('body').evaluate(e=>e.classList.contains('clean')),false);
    await page.click('#settings');
    await meteors.check();
    await page.keyboard.press('Escape');
    await page.context().setOffline(true);
    await page.reload();
    await page.waitForSelector('.ready',{timeout:15000});
    assert.equal(await page.locator('#enter').isEnabled(),true);
    assert.match(await page.locator('#map-detail').textContent(),/16K/);
    assert.equal(await quality.inputValue(),'4k');
    assert.equal(await page.locator('#denoise').inputValue(),'100');
    await page.click('#settings');
    assert.ok(await meteors.isChecked());
    assert.ok(await fireflies.isChecked());
    assert.equal(await posture.inputValue(),'seated');
    await meteors.uncheck();
    await page.keyboard.press('Escape');
    await page.keyboard.press('a');
    assert.ok(await overlay.isChecked());
    await shot('constellation-mobile');
    await page.keyboard.press('a');
    await page.keyboard.press('[');
    assert.equal(await overlayMode.inputValue(),'planets');
    assert.equal(await overlay.isChecked(),false);
    await page.keyboard.press('a');
    assert.match(await page.locator('#toast').textContent(),/地平线下/);
    await page.keyboard.down(']');
    await page.keyboard.down(']');
    await page.keyboard.up(']');
    assert.equal(await overlayMode.inputValue(),'constellations');
    await page.keyboard.press(']');
    assert.equal(await overlayMode.inputValue(),'nebulae');
    assert.ok(await overlay.isChecked());
    await page.keyboard.press('a');
    await page.reload();
    await page.waitForSelector('.ready');
    assert.equal(await overlayMode.inputValue(),'nebulae');
    assert.equal(await overlay.isChecked(),false);
    console.log('Offline reload passed');
    await page.context().setOffline(false);
    for (const [width,height] of [[320,640],[667,375],[810,1080],[1024,768],[1920,1080]]) {
      await page.setViewportSize({width,height});
      await page.keyboard.press('r');
      await page.waitForTimeout(160);
      const bounds = await page.evaluate(()=>Array.from(document.querySelectorAll('main button, h1, .meta'))
        .map(e=>e.getBoundingClientRect()).filter(r=>r.width>0)
        .every(r=>r.left>=0 && r.top>=0 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1));
      assert.ok(bounds, 'Control outside viewport at '+width+'×'+height);
    }
    await page.click('#fullscreen');
    await page.waitForFunction(()=>!!document.fullscreenElement);
    await page.keyboard.press('f');
    await page.waitForFunction(()=>!document.fullscreenElement);
    console.log('Responsive layout and fullscreen passed');
    await page.close();
    for (const [limit,failAt,expected,legacy] of [[8192,0,'8K','high'],[4096,0,'4K','max'],
      [16384,16384,'8K','smooth'],[16384,4096,'兼容模式','invalid']]) {
      const mobile = await browser.newPage({...site,viewport:{width:560,height:720}, serviceWorkers:'block'});
      await mobile.clock.setFixedTime(new Date('2026-07-14T14:00:00Z'));
      mobile.on('pageerror', error=>errors.push(error.message));
      await mobile.addInitScript(({limit,failAt,legacy})=>{
        const proto = WebGL2RenderingContext.prototype;
        const get = proto.getParameter;
        proto.getParameter = function(p) {
          return p===this.MAX_TEXTURE_SIZE ? limit : get.call(this,p);
        };
        const decode = globalThis.createImageBitmap;
        globalThis.createImageBitmap = function(blob,opts) {
          if(failAt && blob.type==='image/png' && (opts?.resizeWidth ?? 16384)>=failAt)
            return Promise.reject(Error('Simulated texture memory budget'));
          return decode.call(this,blob,opts);
        };
        if(!localStorage.getItem('starry-sky.1')) {
          localStorage.setItem('starry-sky.1',JSON.stringify({quality:legacy,stars:1.1,posture:'lying',hour:23,sharpness:.8,
            constellations:true,overlayMode:limit===4096?'invalid':undefined}));
        }
      },{limit,failAt,legacy});
      let downloads = 0;
      mobile.on('request',r=>{if (r.url().endsWith('/milkyway-16k.png')) downloads++;});
      await mobile.goto(url);
      await mobile.waitForSelector('.ready');
      assert.ok((await mobile.locator('#map-detail').textContent()).includes(expected));
      assert.equal(downloads,1);
      assert.equal(await mobile.locator('#quality').inputValue(),legacy==='smooth'?'2k':'4k');
      assert.equal(await mobile.locator('#stars').inputValue(),'110');
      assert.equal(await mobile.locator('#sharpness').inputValue(),'100');
      assert.equal(await mobile.locator('#sound').getAttribute('aria-pressed'),'true');
      assert.equal(await mobile.locator('#hour').textContent(),'22:00');
      assert.equal(await mobile.locator('#posture').inputValue(),'seated');
      assert.ok(await mobile.locator('#fireflies').isChecked());
      assert.equal(await mobile.locator('#meteors').isChecked(),false);
      assert.ok(await mobile.locator('#constellations').isChecked());
      assert.equal(await mobile.locator('#overlayMode').inputValue(),'constellations');
      if(limit===4096) {
        await mobile.click('#settings');
        await mobile.selectOption('#quality','8k');
        await mobile.keyboard.press('Escape');
        await mobile.reload();
        await mobile.waitForSelector('.ready');
        assert.equal(await mobile.locator('#quality').inputValue(),'8k');
      }
      await mobile.close();
    }
    console.log('Texture limits, allocation fallback and v1 preference migration passed');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  server.close();
}
