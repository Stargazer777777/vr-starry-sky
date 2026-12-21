import {strict as assert} from 'node:assert';
import {once} from 'node:events';
import {mkdir} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {serve} from '../server.mjs';

const {chromium} = await import('playwright').catch(() =>
  import(pathToFileURL(resolve(dirname(process.execPath),'../node_modules/playwright/index.mjs'))));
const server = serve(0);
await once(server,'listening');
const url = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({channel:'chrome',headless:true,args:['--enable-unsafe-swiftshader']});
await mkdir('artifacts',{recursive:true});
try {
  const page = await browser.newPage({viewport:{width:1280,height:800},timezoneId:'UTC'});
  const errors = [], requests = [];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>requests.push(r.url()));
  await page.clock.setFixedTime(new Date('2026-03-23T20:00Z'));
  await page.addInitScript(()=>{
    window.fixes = [];
    Object.defineProperty(navigator,'geolocation',{value:{
      getCurrentPosition(ok,error,options) { fixes.push({ok,error,options}); },
    }});
  });
  const fix = (latitude,longitude) => page.evaluate(coords=>fixes.at(-1).ok({coords}),{latitude,longitude});
  const fail = code => page.evaluate(code=>fixes.at(-1).error({code}),code);
  const value = id => page.locator('#'+id).inputValue();
  const label = id => page.locator('#'+id).textContent();
  async function shot(name) {
    await page.waitForTimeout(500);
    await page.screenshot({path:'artifacts/'+name+'.png'});
  }
  await page.goto(url);
  await page.waitForSelector('.ready');
  assert.equal(await page.evaluate(()=>fixes.length),1);
  assert.equal(await label('hour'),'20:00');
  await fail(1);
  await page.click('#settings');
  assert.match(await label('geoStatus'),/未获定位权限.*示例/);
  await page.click('#locate');
  await fail(3);
  assert.match(await label('geoStatus'),/超时/);
  await page.click('#locate');
  await fix(40.71,-74.01);
  assert.equal(await label('geoStatus'),'设备定位');
  assert.equal(await value('longitude'),'-74.01');
  assert.equal(await label('hour'),'16:00');
  assert.equal(await page.evaluate(()=>localStorage.getItem('starry-sky.site')),null);
  for (const button of ['findSun','findMoon']) assert.ok(await page.locator('#'+button).isEnabled());
  await shot('local-settings');
  await page.click('#findSun');
  await shot('sun');
  await page.keyboard.press('r');
  await shot('daylight');
  await page.click('#settings');
  await page.click('#findMoon');
  await shot('day-moon');
  await page.click('#settings');
  await page.click('#locate');
  await page.fill('#longitude','181');
  assert.match(await label('geoStatus'),/有效经纬度/);
  await page.fill('#longitude','151.2093');
  await page.fill('#latitude','-33.8688');
  await page.keyboard.press('Enter');
  await fix(0,0); // The earlier request resolves after the manual edit.
  assert.equal(await value('latitude'),'-33.8688');
  assert.equal(await value('longitude'),'151.2093');
  assert.equal(await value('date'),'2026-03-24');
  assert.equal(await label('hour'),'07:00');
  await page.fill('#time','1394');
  assert.equal(await label('hour'),'23:14');
  await page.clock.setFixedTime(new Date('2026-09-18T12:00Z'));
  await page.fill('#stars','110');
  assert.equal(await label('hour'),'23:14');
  await page.click('#now');
  assert.equal(await label('hour'),'22:00');
  await page.clock.setFixedTime(new Date('2026-09-18T12:01Z'));
  await page.waitForFunction(()=>document.getElementById('hour').textContent==='22:01');
  await page.reload();
  await page.waitForSelector('.ready');
  await fail(2);
  assert.match(await label('geoStatus'),/不可用.*手动位置/);
  assert.equal(await value('latitude'),'-33.8688');
  assert.equal(await label('hour'),'22:01');
  await page.click('#settings');
  await page.click('#locate');
  await fix(31.23,121.47);
  assert.ok(await page.locator('#findSun').isDisabled());
  assert.ok(await page.locator('#findMoon').isEnabled());
  await page.click('#findMoon');
  await shot('moon');
  await page.keyboard.press('r');
  await shot('moonlit-sky');
  await page.click('#settings');
  await page.fill('#time','1060');
  await page.locator('#flatHorizon').check();
  await page.click('#findSun');
  await shot('sunset');
  await page.keyboard.press('r');
  await page.click('#settings');
  await page.locator('#flatHorizon').uncheck();
  await page.fill('#date','2026-07-14');
  await page.fill('#time','1320');
  assert.ok(await page.locator('#findSun').isDisabled());
  assert.ok(await page.locator('#findMoon').isDisabled());
  await page.keyboard.press('Escape');
  await page.keyboard.press('t');
  assert.equal(await label('mode'),'实时');
  assert.equal(await value('date'),'2026-09-18');
  await page.setViewportSize({width:320,height:660});
  await page.click('#settings');
  await shot('mobile-location');
  assert.ok(await page.locator('#panel').evaluate(p=>p.scrollWidth<=p.clientWidth));
  assert.ok(requests.every(s=>s.startsWith(url) && !s.includes('151.2093')));
  assert.deepEqual(errors,[]);

  // Isolate the body pass and compare the actual disc with the surrounding
  // sky at the same world angle, without relying on HUD labels.
  await page.goto(url+'/data/OFL.txt');
  const result = await page.evaluate(async ()=>{
    const {createRenderer} = await import('/src/renderer.js');
    const {skyAt,viewRotation,perspective,DEG} = await import('/src/sky.js');
    const canvas = document.createElement('canvas');
    const size = canvas.width = canvas.height = 512;
    const {draw,gl} = await createRenderer(canvas);
    const projection = perspective(3*DEG,1);
    const viewport = {x:0,y:0,width:size,height:size};
    const settings = {exposure:1,galaxy:0,stars:0,chroma:1,twinkle:0};
    function sample(sky,key) {
      const body = sky[key];
      const view = viewRotation((body.azimuth-180)*DEG,body.altitude*DEG);
      const camera = {projection,view,viewport,eye:[0,.85,0]};
      const pixels = () => {
        draw(camera,0,settings,sky);
        const data = new Uint8Array(size*size*4);
        gl.readPixels(0,0,size,size,gl.RGBA,gl.UNSIGNED_BYTE,data);
        return data;
      };
      const actual = pixels();
      body.up = false;
      const bare = pixels();
      body.up = true;
      let total = 0, lit = 0, outside = 0, change = 0;
      const r = Math.tan(body.radius)*projection[5]*size/2;
      for (let i=0; i<size*size; i++) {
        const d = Math.hypot(i%size+.5-size/2,Math.floor(i/size)+.5-size/2)/r;
        // Red saturates in the sunset glow. Measure luminance for the Sun.
        const diff = key === 'sun'
          ? .2126*(actual[i*4]-bare[i*4]) + .7152*(actual[i*4+1]-bare[i*4+1]) + .0722*(actual[i*4+2]-bare[i*4+2])
          : actual[i*4] - bare[i*4];
        if (d < 1) {
          total++;
          if (diff > (key === 'sun' ? 12 : 45)) lit++;
          change += diff;
        }
        if (d > 1.04 && Math.abs(diff)>2) outside++;
      }
      return {lit:lit/total,change:change/total,outside,error:gl.getError()};
    }
    const both = skyAt(Date.parse('2026-03-23T20:00Z'),40.71,-74.01);
    const evening = skyAt(Date.parse('2026-09-18T09:40Z'),31.23,121.47);
    const behindRidge = sample(evening,'sun');
    settings.flatHorizon = true;
    const sunset = sample(evening,'sun');
    return {
      behindRidge,sunset,
      sun:sample(both,'sun'), dayMoon:sample(both,'moon'),
      quarter:sample(skyAt(Date.parse('2026-09-18T12:00Z'),31.23,121.47),'moon'),
      full:sample(skyAt(Date.parse('2026-06-29T23:10Z'),51.5,-.12),'moon'),
    };
  });
  console.table(result);
  for (const {error,outside} of Object.values(result)) {
    assert.equal(error,0);
    assert.equal(outside,0);
  }
  assert.ok(result.sun.change>10);
  assert.ok(result.sun.lit>.94);
  assert.equal(result.behindRidge.change,0);
  assert.ok(result.sunset.change>12 && result.sunset.lit>.94);
  assert.ok(result.dayMoon.lit>.15 && result.dayMoon.lit<.4);
  assert.ok(result.quarter.lit>.4 && result.quarter.lit<.52);
  assert.ok(result.full.lit>.94);
  console.log('Geolocation, fallback, local clock, manual sites and real Sun/Moon pixels passed.');
} finally {
  await browser.close();
  server.close();
}
