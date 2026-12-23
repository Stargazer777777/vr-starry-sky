import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {once} from 'node:events';
import {get} from 'node:https';
import {serve} from '../server.mjs';
import {temporaryCertificate} from '../quest.mjs';

test('HTTP serves assets with correct MIME types and excludes project files', async t => {
  const server = serve(0);
  t.after(()=>server.close());
  await once(server,'listening');
  const url = 'http://127.0.0.1:'+server.address().port;
  for (const [path,mime] of [['/','text/html'],['/src/app.js','text/javascript'],
    ['/data/constellations.js','text/javascript'],['/src/meteors.js','text/javascript'],
    ['/data/deep-sky.js','text/javascript'],['/src/overlays.js','text/javascript'],
    ['/data/nebulae.webp','image/webp'],['/src/celestial.js','text/javascript'],
    ['/data/lroc_color_2k.jpg','image/jpeg'],['/vendor/astronomy.js','text/javascript'],
    ['/data/galaxy-8k.webp','image/webp'],['/data/milkyway-16k.png','image/png'],
    ['/data/hyg.bin','application/octet-stream']]) {
    const res = await fetch(url+path,{method:'HEAD'});
    assert.equal(res.status,200);
    assert.ok(res.headers.get('Content-Type').startsWith(mime));
    assert.ok(Number(res.headers.get('Content-Length'))>0);
    const check = await fetch(url+path,{headers:{'If-None-Match':res.headers.get('etag')}});
    assert.equal(check.status,304);
  }
  for(const path of ['/server.mjs','/.cache/hyg.csv','/..%2fserver.mjs','/../.git/config','/%']) {
    assert.ok([403,404].includes((await fetch(url+path)).status));
  }
  assert.equal((await fetch(url,{method:'POST'})).status,405);
});

test('Quest LAN helper serves the same app over certificate-verified loopback HTTPS', async t => {
  const host = '127.0.0.1';
  const tls = temporaryCertificate([host]);
  const server = serve(0,host,tls);
  t.after(()=>server.close());
  await once(server,'listening');
  const data = await new Promise((ok,fail) => {
    get({hostname:host, port:server.address().port, path:'/', ca:tls.cert}, res => {
      let result='';
      res.setEncoding('utf8').on('data',v=>result+=v).on('end',()=>ok(result));
    }).on('error',fail);
  });
  assert.match(data,/星野 · 当地天空/);
});
