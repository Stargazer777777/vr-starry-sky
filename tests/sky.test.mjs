import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DEG, equatorialToWorld, galacticToEquatorial, makeDome, multiply, skyAt,
  readCatalog, rotate, viewRotation, perspective, eyeHeight} from '../public/src/sky.js';
import {Observation, validSite} from '../public/src/observation.js';
import {makeMeadow, visibleRanges} from '../public/src/meadow.js';
import {createMeteorShower} from '../public/src/meteors.js';
import {adjustFromSticks, cameraForEye, steadyZoomView, turnAnchor} from '../public/src/xr.js';
import {defaultQuality, layerRequests, previewRatio} from '../public/src/resolution.js';
import {gripSteps, panelPoint, placePanel} from '../public/src/xr-panel.js';
import {constellations} from '../public/data/constellations.js';
import {clusters, nebulae} from '../public/data/deep-sky.js';
import {makeDeepSky, writePlanets} from '../public/src/celestial.js';
import {pickMarker} from '../public/src/overlays.js';

const raw = readFileSync(new URL('../public/data/hyg.bin',import.meta.url));
const stars = readCatalog(raw.buffer.slice(raw.byteOffset, raw.byteOffset+raw.byteLength));
const close = (a,b,epsilon) => assert.ok(Math.abs(b-a)<epsilon, a+' expected '+b+' ± '+epsilon);
const summer = (hour = 22) => equatorialToWorld(Date.UTC(2026,6,14,hour-8),32,120);

function findStar(ra, dec) {
  const c = Math.cos(dec*DEG);
  const u = [Math.cos(ra*DEG)*c,Math.sin(ra*DEG)*c,Math.sin(dec*DEG)];
  for (let i=0; i<stars.vertices.length; i+=8) {
    const record = stars.vertices.subarray(i,i+8);
    if (Math.hypot(record[0]-u[0],record[1]-u[1],record[2]-u[2]) < .00004) return record;
  }
  assert.fail('Missing position '+ra+' '+dec);
}
function checkPosition(star,time,az,alt) {
  const [x,y,z] = rotate(summer(time), ...star);
  close((360+Math.atan2(-x,z)/DEG)%360,az,.04);
  close(Math.asin(y)/DEG,alt,.02);
}

test('HYG records are sorted, finite, normalized and exclude the Sun', () => {
  assert.equal(stars.vertices.length, 83479*8);
  assert.equal(stars.brightCount,25791);
  const v = stars.vertices;
  let last = -1.45;
  for (let i=0; i<v.length; i+=8) {
    close(Math.hypot(v[i],v[i+1],v[i+2]),1,.00003);
    assert.ok(v[i+3] >= last && v[i+3] <= 9);
    last = v[i+3];
    for (let j=i+4; j<=i+7; j++) assert.ok(v[j] >= 0 && v[j] <= 1);
  }
});

test('All 88 figures use distinct HYG segments with a nearby Chinese name', () => {
  assert.equal(constellations.length,88);
  assert.equal(new Set(constellations.map(c=>c.name)).size,88);
  const edges = new Set(), members = new Set();
  for (const {id,name,anchor,lines} of constellations) {
    assert.match(name,/^[\p{Script=Han}]{2,3}座$/u);
    close(Math.hypot(...anchor),1,.000002);
    let nearest = Infinity;
    for (const [a,b] of lines) {
      assert.ok(Number.isInteger(a) && Number.isInteger(b) && 0<=a && a<b && b<stars.brightCount,id);
      assert.ok(!edges.has(a+','+b),id);
      edges.add(a+','+b);
      members.add(a).add(b);
      const star = i => stars.vertices.subarray(i*8,i*8+3);
      const u = star(a), v = star(b);
      const length = Math.hypot(...u.map((x,k)=>x-v[k]));
      assert.ok(length>.005 && length<.44,id);
      nearest = Math.min(nearest, ...[u,v].map(p=>Math.hypot(...p.map((x,k)=>x-anchor[k]))));
    }
    assert.ok(nearest>3*DEG && nearest<10*DEG, id+' label distance '+nearest/DEG);
  }
  assert.equal(edges.size,657);
  assert.equal(members.size,697);
  for (const [id,ra,dec] of [['Lyr',279.2346,38.783692],['Cyg',310.35798,45.280338],
    ['Aql',297.69582,8.868322],['Sco',247.35192,-26.432002],['UMi',37.94625,89.264109]]) {
    const index = findStar(ra,dec).byteOffset / (8*Float32Array.BYTES_PER_ELEMENT);
    assert.ok(constellations.find(c=>c.id===id).lines.flat().includes(index),id);
  }
});

test('Deep-sky targets have distinct labels and normalized J2000 directions', () => {
  assert.equal(nebulae.length,36);
  assert.equal(clusters.length,69);
  const all = [...constellations,...nebulae,...clusters];
  assert.equal(new Set(all.map(o=>o.id)).size,all.length);
  for (const {anchor} of [...nebulae,...clusters]) close(Math.hypot(...anchor),1,1e-6);
  for (const [group,id,name,ra,dec] of [
    [nebulae,'M42','猎户座大星云',83.81867,-5.38967],
    [nebulae,'M8','礁湖星云',270.92196,-24.38017],
    [clusters,'M45','昴星团',56.86917,24.10528],
    [clusters,'NGC5139','半人马座ω星团',201.69121,-47.47703],
  ]) {
    const target = group.find(o=>o.id===id);
    assert.equal(target.name,name);
    const [x,y,z] = target.anchor;
    close((360+Math.atan2(y,x)/DEG)%360,ra,.001);
    close(Math.asin(z)/DEG,dec,.001);
  }
  assert.ok(clusters.find(o=>o.id==='M13').globular);
  assert.ok(!clusters.find(o=>o.id==='M45').globular);
});

test('Deep-sky geometry stays fixed, shares label anchors and uses catalogue diameters', () => {
  const {patches,members} = makeDeepSky();
  const objects = [...nebulae,...clusters];
  assert.equal(patches.length,objects.length*8);
  assert.ok(patches.every(Number.isFinite) && members.every(Number.isFinite));
  assert.deepEqual(makeDeepSky().members,members);
  for (const [i,o] of objects.entries()) {
    const patch = patches.subarray(i*8,i*8+8);
    assert.deepEqual(patch.slice(0,3),new Float32Array(o.anchor));
    assert.equal(patch[7],i<nebulae.length ? i : o.globular ? -2 : -1);
    if (o.major) close(2*Math.atan(patch[3])*60/DEG,o.major,.0001);
  }
  for (let i=0;i<members.length;i+=8) close(Math.hypot(...members.subarray(i,i+3)),1,1e-6);
});

test('Preview picks the closest marker and the planet stream excludes objects below the horizon', () => {
  const sky = skyAt(Date.parse('2020-07-20T14:00Z'),32,120);
  const view = viewRotation(-9*DEG,18.5*DEG), focal = 432/Math.tan(30.5*DEG);
  assert.equal(pickMarker('planets',sky,view,focal,564-768,252-432).id,'Jupiter');
  assert.equal(pickMarker('nebulae',sky,view,focal,838-768,232-432).id,'M8');
  assert.equal(pickMarker('clusters',sky,view,focal,911-768,333-432).id,'M6');
  assert.equal(pickMarker('nebulae',sky,view,focal,0,0),undefined);
  const buffer = new Float32Array(7*15);
  assert.equal(writePlanets(buffer,sky.planets),3);
  assert.ok(buffer.every(Number.isFinite));
  assert.equal(writePlanets(buffer,skyAt(Date.parse('2026-07-14T14:00Z'),32,120).planets),0);
});

// Astropy 7.1 get_body + AltAz at sea level, with no atmospheric refraction.
test('Seven apparent planets follow the observation and share one set of directions per snapshot', () => {
  const sky = skyAt(Date.parse('2026-11-13T21:00Z'),32,120);
  assert.equal(sky.planets,sky.planets);
  assert.equal(sky.planets.length,7);
  for (const [id,az,alt] of [
    ['Mercury',101.9149,-2.1600],['Venus',108.3155,8.8670],['Mars',128.7225,65.2583],
    ['Jupiter',130.1518,63.9568],['Saturn',287.2678,-23.7633],
    ['Uranus',276.5815,30.9127],['Neptune',290.3602,-30.0276],
  ]) {
    const body = sky.planets.find(p=>p.id===id);
    assert.ok(body.radius>0 && body.radius<.02*DEG && Number.isFinite(body.mag));
    close(Math.hypot(...body.pole),1,1e-6);
    close(Math.hypot(...body.anchor),1,1e-7);
    const [x,y,z] = rotate(sky.stars,...body.anchor);
    close((360+Math.atan2(-x,z)/DEG)%360,az,.015);
    close(Math.asin(y)/DEG,alt,.015);
    assert.equal(body.up,alt>0);
  }
  const south = skyAt(Date.parse('2026-12-21T12:00Z'),-33.8688,151.2093);
  const saturn = south.planets.find(p=>p.id==='Saturn');
  close(saturn.azimuth,293.6225,.015);
  close(saturn.altitude,29.4696,.015);
  assert.ok(skyAt(Date.parse('2026-07-14T14:00Z'),32,120).planets.every(p=>!p.up));
});

test('Grip taps, holds and overlapping WebXR input reports produce one step per press', () => {
  const session = new EventTarget();
  const button = {pressed:false,value:0};
  const right = {handedness:'right',gamepad:{buttons:[{},button]}};
  const left = {handedness:'left'};
  const hand = {handedness:'left',hand:{},gamepad:{buttons:[{},{pressed:true}]}};
  session.visibilityState = 'visible';
  session.inputSources = [left,right,hand];
  const read = gripSteps(session);
  const emit = (inputSource,down) => session.dispatchEvent(Object.assign(
    new Event(down?'squeezestart':'squeezeend'),{inputSource}));
  emit(hand,true);
  emit({handedness:'none'},true);
  assert.equal(read(),0);
  emit(left,true); emit(left,false);
  assert.equal(read(),-1);
  button.value = .8;
  assert.equal(read(),1);
  emit(right,true);
  assert.equal(read(),0);
  button.value = 0;
  assert.equal(read(),0);
  emit(right,false);
  emit(right,true);
  assert.equal(read(),1);
  button.pressed = true;
  assert.equal(read(),0);
  emit(right,false);
  assert.equal(read(),0);
  button.pressed = false;
  assert.equal(read(),0);
  session.visibilityState = 'hidden';
  emit(left,true);
  assert.equal(read(),0);
  session.visibilityState = 'visible';
  assert.equal(read(),0);
  session.dispatchEvent(Object.assign(new Event('inputsourceschange'),{removed:[left]}));
  emit(left,true);
  assert.equal(read(),-1);
});

// Independent Astropy AltAz reference, atmosphere off, 120°E 32°N,
// 2026-07-14 14:00 and 17:00 UTC. Allow for aberration and nutation.
test('Summer Triangle, Antares, Polaris and galactic centre match the local sky', () => {
  const vega = findStar(279.2346,38.783692);
  const altair = findStar(297.69582,8.868322);
  const deneb = findStar(310.35798,45.280338);
  const antares = findStar(247.35192,-26.432002);
  const polaris = findStar(37.94625,89.264109);
  checkPosition(vega,22,59.0725,74.5868);
  checkPosition(altair,22,117.1016,49.7967);
  checkPosition(deneb,22,55.8296,50.7779);
  checkPosition(antares,22,195.1674,29.8562);
  checkPosition(polaris,22,.4346,31.4907);
  checkPosition(galacticToEquatorial,22,175.6201,28.9107);
  checkPosition(vega,25,294.4886,66.2047);
  checkPosition(deneb,25,9.0555,76.4226);
  checkPosition(galacticToEquatorial,25,216.8585,17.8047);
  assert.ok(antares[4] > 3*antares[6] && vega[6] > 1.3*vega[4]);
});

test('Galactic coordinates increase towards Cygnus, sky seam closes and poles meet', () => {
  const {vertices:v,indices} = makeDome();
  const i = (64*257+128)*5;
  close(v[i],1,.00001);
  assert.equal(v[i+3],.5);
  assert.equal(v[i+4],.5);
  const m = multiply(summer(),galacticToEquatorial);
  const direction = rotate(m, ...v.subarray(i-5*56,i-5*56+3));
  assert.ok(direction[0]<0 && direction[2]>0);
  assert.equal(indices.length,256*128*6);
  for (let j=0; j<=128; j++) {
    const first = j*257*5;
    for(let k=0;k<3;k++) close(v[first+k],v[first+k+256*5],.000001);
  }
});

function seededShower(seed) {
  return createMeteorShower(() => ((seed=Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
}

test('Meteor tracks stay fixed during head motion and are independent of frame rate', () => {
  const sky = summer(), view = viewRotation(.1,.4);
  const moving = seededShower(14);
  const [opening] = moving(0,view,sky);
  const start = [...opening.start], delta = [...opening.delta];
  moving(.15,viewRotation(-1,1),summer(25));
  assert.deepEqual(opening.start,start);
  assert.deepEqual(opening.delta,delta);
  close(opening.phase,.15/opening.duration,1e-8);
  const fast = seededShower(14), slow = seededShower(14);
  fast(0,view,sky);
  slow(0,view,sky);
  for (let i=1; i<=12; i++) {
    for (let frame=1; frame<=72; frame++) fast(i-1+frame/72,view,sky);
    assert.deepEqual(fast(i,view,sky),slow(i,view,sky));
  }
  for (const t of [1000,1]) {
    const resumed = fast(t,view,sky);
    assert.equal(resumed.length,1);
    assert.equal(resumed[0].phase,0);
  }
});

test('The shower spans faint streaks, shallow grazers and fragmenting fireballs', () => {
  const sky = summer(), view = viewRotation(0,.3);
  const update = seededShower(14), tracks = new Set();
  for (let i=0; i<600; i++) {
    const active = update(i/10,view,sky);
    assert.ok(active.length<96);
    for (const m of active) {
      assert.ok(Number.isFinite(m.phase) && m.phase<=2.6);
      tracks.add(m);
    }
  }
  const all = [...tracks];
  const fireballs = all.filter(m=>m.kind==='fireball');
  const fragments = all.filter(m=>m.kind==='fragment');
  assert.ok(fireballs.length>4 && fragments.length>4);
  assert.ok(all.some(m=>m.kind==='streak' && m.power<.45 && m.radius<.4 && m.duration<.35));
  assert.ok(all.some(m=>m.kind==='grazer' && m.duration>1.6 && Math.hypot(...m.delta)>.6));
  assert.ok(new Set(all.map(m=>m.tint.join())).size>=6);
  for (const m of fragments) {
    const parent = fireballs.find(f=>f.born + f.flare*f.duration === m.born);
    assert.ok(parent && parent.power>m.power && parent.radius>m.radius);
    for (let i=0; i<3; i++) close(m.start[i],parent.start[i]+parent.flare*parent.delta[i],1e-8);
  }
});

test('Seated and lying keep the tracked view and stereo baseline, changing only height', () => {
  const anchor = {x:1,y:.5,z:-1};
  const projectionMatrix = perspective(96*DEG,1);
  for (const view of [viewRotation(0,0),viewRotation(.6,-.25),viewRotation(-.3,Math.PI/2)]) {
    const [a,b,c,d,e,f,g,h,i] = view;
    const matrix = [a,b,c,0, d,e,f,0, g,h,i,0, 0,0,0,1];
    for (const [posture,height] of [['seated',.85],['lying',.235]]) {
      const pair = [-.032,.032].map(offset=>{
        const position = {x:anchor.x+.1+a*offset,y:anchor.y+.04+d*offset,z:anchor.z-.2+g*offset};
        const camera = cameraForEye({transform:{inverse:{matrix},position},projectionMatrix},null,anchor,posture);
        assert.deepEqual([...camera.view],[...view]);
        assert.equal(camera.projection,projectionMatrix);
        close(camera.eye[0],.1+a*offset,1e-6);
        close(camera.eye[1],height+.04+d*offset,1e-6);
        close(camera.eye[2],-.2+g*offset,1e-6);
        return camera;
      });
      const [x,y,z] = rotate(pair[0].view,...pair[0].eye.map((v,i)=>v-pair[1].eye[i]));
      close(x,-.064,.00001);close(y,0,.00001);close(z,0,.00001);
    }
  }
});

test('VR zoom scales both focal lengths without changing lens centres or multiplying near disparity', () => {
  const anchor = {x:1,y:1,z:0}, head = {x:1.2,y:1.1,z:.4};
  const matrix = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
  for (const side of [-1,1]) {
    const projectionMatrix = perspective(96*DEG,1.1);
    projectionMatrix[8] = side*.09;
    projectionMatrix[9] = .04;
    const native = projectionMatrix.slice();
    const position = {...head,x:head.x+side*.032};
    const view = {projectionMatrix,transform:{inverse:{matrix},position}};
    for (const zoom of [2,4.3,64]) {
      const camera = cameraForEye(view,null,anchor,'lying',undefined,zoom,{matrix,position:head});
      native.forEach((v,i)=>close(camera.projection[i],i === 0 || i === 5 ? v*zoom : v,1e-5));
      assert.deepEqual(projectionMatrix,native);
      close((camera.eye[0]-.2)*zoom,side*.032,1e-10);
      close(camera.eye[1],.335,1e-10);
      close(camera.eye[2],.4,1e-10);
    }
  }
});

function headMatrix([a,b,c,d,e,f,g,h,i]) {
  return [a,d,g,0, b,e,h,0, c,f,i,0, 0,0,0,1];
}

test('Small head movements stay at normal screen speed across magnifications, including at the zenith', () => {
  for (const fps of [36,72,90,120]) {
    const aim = {};
    const base = viewRotation(179.98*DEG,Math.PI/2);
    const target = [-base[2],-base[5],-base[8]];
    steadyZoomView(aim,headMatrix(base),4,0);
    for (let frame=0; frame<fps*2; frame++) {
      const t = 2*Math.PI*frame/fps;
      const zoom = [2,4,16,64][Math.floor(2*frame/fps)];
      const raw = multiply(viewRotation(.07*DEG*Math.sin(7*t),.12*DEG*Math.cos(2*t)),base);
      const steady = steadyZoomView(aim,headMatrix(raw),zoom,1/fps) ?? raw;
      const [x,y,z] = rotate(raw,...target);
      const [sx,sy,sz] = rotate(steady,...target);
      close(zoom*sx/sz,x/z,1e-6);
      close(zoom*sy/sz,y/z,1e-6);
    }
  }
});

test('Telescope follows deliberate turns, releases immediately and re-aims after interrupted tracking', () => {
  for (const fps of [36,72,90,120]) {
    const aim = {};
    function pan(yaw, zoom = 64, dt = 1/fps) {
      const raw = viewRotation(yaw*DEG,0);
      const view = steadyZoomView(aim,headMatrix(raw),zoom,dt) ?? raw;
      return Math.atan2(view[6],view[8])/DEG;
    }
    for (let i=0; i<fps; i++) pan(5*i/fps);
    const moved = pan(5);
    assert.ok(moved>4.65 && moved<=5);
    let settled;
    for (let i=0; i<fps; i++) settled = pan(5);
    assert.ok(settled>=moved && (settled-moved)*64<4);
    close(pan(5.1,1),5.1,1e-5);
    close(pan(5.12),5.12,1e-5);
    close(pan(5.2,64,0),5.2,1e-5);
    close(pan(5.1),5.2-.1/64,1e-5);
  }
});

test('Stabilised eyes keep live roll and the head-local baseline during stick turns', () => {
  const aim = {}, head = {x:.1,y:.4,z:.2};
  steadyZoomView(aim,headMatrix(viewRotation(0,.6)),64,0);
  const raw = multiply([0,1,0,-1,0,0,0,0,1],viewRotation(0,.6+.15*DEG));
  const viewer = {matrix:headMatrix(raw),position:head};
  const view = steadyZoomView(aim,viewer.matrix,64,1/72);
  const turn = viewRotation(.3,0);
  const [a,b,c,d,e,f,g,h,i] = raw;
  const matrix = [a,b,c,0, d,e,f,0, g,h,i,0, 0,0,0,1];
  const pair = [-.032,.032].map(offset=>{
    const position = {x:head.x+a*offset,y:head.y+d*offset,z:head.z+g*offset};
    const eye = {projectionMatrix:perspective(96*DEG,1),transform:{position,inverse:{matrix}}};
    return cameraForEye(eye,null,head,'seated',turn,64,viewer,view);
  });
  const expected = multiply([0,1,0,-1,0,0,0,0,1],viewRotation(.3,.6+.15*DEG/64));
  for (const eye of pair) eye.view.forEach((v,k)=>close(v,expected[k],1e-6));
  const [x,y,z] = rotate(pair[0].view,...pair[1].eye.map((v,k)=>(v-pair[0].eye[k])*64));
  close(x,.064,1e-7); close(y,0,1e-7); close(z,0,1e-7);
});

test('VR panel rays follow the opening pose even when lying down or rolling the head', () => {
  const poses = [
    [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,1.57,0,1],
    [1,0,0,0, 0,0,1,0, 0,-1,0,0, .1,.37,-.2,1],
    [0,1,0,0, -1,0,0,0, 0,0,1,0, -.6,1.1,.25,1],
  ];
  for (const head of poses) {
    const panel = placePanel(head);
    const ray = [...head];
    const center = panelPoint(panel,ray);
    close(center.x,600,.001);
    close(center.y,416,.001);
    // A parallel ray 20 cm right and 10 cm above the centre.
    for (let i=0;i<3;i++) ray[12+i] += .2*head[i]+.1*head[4+i];
    const offset = panelPoint(panel,ray);
    close(offset.x,760,.001);
    close(offset.y,336,.001);
    for (let i=0;i<3;i++) ray[8+i] = -head[8+i];
    assert.equal(panelPoint(panel,ray),null);
    for (let i=0;i<3;i++) ray[8+i] = head[i];
    assert.equal(panelPoint(panel,ray),null);
  }
});

test('XR targets 8K, 4K or 2K across both eyes and only falls back to lower tiers', () => {
  assert.equal(defaultQuality,'4k');
  assert.equal(layerRequests('8k')[0].factor,1);
  assert.equal(layerRequests('4k')[0].factor,1);
  assert.equal(layerRequests('2k')[0].factor,.5);
  for (const eyeWidth of [1440, 1920, 2048, 2064, 3840]) {
    const requests = layerRequests('8k',eyeWidth);
    assert.deepEqual(requests.map(r=>r.tier),['8k','4k','2k']);
    assert.deepEqual(requests.map(r=>Math.round(r.factor*eyeWidth)),[4096,2048,1024]);
    assert.deepEqual(layerRequests('4k',eyeWidth),requests.slice(1));
    assert.deepEqual(layerRequests('2k',eyeWidth),requests.slice(2));
  }
});

test('preview respects each resolution, aspect ratio and physical pixel density', () => {
  for (const [quality,limit] of [['8k',8192],['4k',4096],['2k',2048]]) {
    close(previewRatio(quality,4096,2304,2)*4096,limit,.01);
    close(previewRatio(quality,2304,4096,2)*4096,limit,.01);
    assert.equal(previewRatio(quality,1280,720,1),1);
  }
});

test('Touch sticks cross midnight and click resumes wall time even while tilted', t => {
  let now = Date.UTC(2026,6,14,15,55);
  t.mock.method(Date,'now',() => now);
  const state = new Observation({latitude:32,longitude:120}), stick = {};
  const controls = (left,x,y,pressed = false) => [
    {handedness:'left',gamepad:{axes:[0,0,left,0],buttons:[{},{},{},{pressed}]}},
    {handedness:'right',gamepad:{axes:[0,0,x,y]}},
    {handedness:'none'},
  ];
  const move = (args,dt = 1,panel = false) => adjustFromSticks(controls(...args),dt,state,stick,panel);
  assert.equal(move([.2,-.28,-1]),0);
  assert.equal(state.live,true);
  close(move([1,1,0]),45*DEG,1e-9);
  assert.equal(state.utc,now+1728000);
  assert.equal(state.date,'2026-07-15');
  assert.equal(state.live,false);
  close(move([0,-.64,1],.5),-11.25*DEG,1e-9);
  now+=120000;
  state.tick();
  assert.equal(state.clock,'00:23');
  assert.equal(move([-1,0,1],15),0);
  assert.equal(state.clock,'17:11');
  assert.equal(move([1,1,1],1,true),0);
  assert.equal(state.clock,'17:11');
  move([1,0,0,true]);
  assert.equal(state.live,true);
  assert.equal(state.utc,now);
  now+=3600000;
  state.tick();
  move([1,0,0]);
  assert.equal(state.clock,'00:57');
  assert.equal(state.live,true);
  move([0,0,0]);
  move([1,0,0]);
  assert.equal(state.live,false);
  move([0,0,0,true],1,true);
  assert.equal(state.utc,now);
});

test('Holding the left trigger zooms continuously and isolates both time shortcuts until release', () => {
  const obs = new Observation({latitude:32,longitude:120}), stick = {};
  obs.setLocal(1320,'2026-07-14');
  const preview = obs.utc;
  const trigger = {value:.8}, click = {};
  const axes = [0,0,.8,-.28];
  const left = {handedness:'left',gamepad:{axes,buttons:[trigger,{},{},click]}};
  const right = {handedness:'right',gamepad:{axes:[0,0,1,0]}};
  const step = (dt = 1/72, panel = false) => adjustFromSticks([left,right],dt,obs,stick,panel);
  close(step(),45*DEG/72/4,1e-9);
  assert.equal(stick.zoom,4);
  click.pressed = true;
  axes[3] = -.64;
  for (let i=0; i<72; i++) step();
  close(stick.zoom,4*2**.75,1e-9);
  axes[3] = .64;
  for (let i=0; i<90; i++) step(1/90);
  close(stick.zoom,4,1e-9);
  axes[3] = 1;
  step(2);
  assert.equal(stick.zoom,2);
  axes[3] = -1;
  step(5);
  assert.equal(stick.zoom,64);
  trigger.value = 0;
  step();
  assert.equal(stick.zoom,1);
  click.pressed = false;
  step();
  assert.equal(obs.utc,preview);
  assert.equal(obs.live,false);
  axes[2] = axes[3] = 0;
  step();
  axes[2] = -1;
  step();
  assert.ok(obs.utc < preview);
  click.pressed = true;
  step();
  assert.equal(obs.live,true);
  click.pressed = false;
  trigger.pressed = true;
  step();
  assert.equal(stick.zoom,64);
  assert.equal(obs.live,true);
  assert.equal(step(1,true),0);
  assert.equal(stick.zoom,1);
  adjustFromSticks([{...left,hand:{}},right],1,obs,stick);
  assert.equal(stick.zoom,1);
});

test('Local calendar follows the site, DST gaps, folds and fractional offsets', () => {
  const obs = new Observation({latitude:40.71,longitude:-74.01});
  obs.setLocal(90,'2026-03-08');
  assert.equal(obs.utc,Date.parse('2026-03-08T06:30Z'));
  obs.setLocal(150);
  assert.equal(obs.clock,'03:30');
  obs.changeDay(-1);
  assert.equal(obs.utc,Date.parse('2026-03-07T08:30Z'));
  obs.setLocal(30,'2026-11-01');
  obs.shift(3600000);
  assert.equal(obs.clock,'01:30');
  assert.equal(obs.offset,'UTC−04:00');
  obs.shift(3600000);
  assert.equal(obs.clock,'01:30');
  assert.equal(obs.offset,'UTC−05:00');
  const utc = obs.utc;
  obs.setSite({latitude:27.7172,longitude:85.324},'manual');
  assert.equal(obs.utc,utc);
  assert.equal(obs.clock,'12:15');
  assert.equal(obs.offset,'UTC+05:45');
  for (const pair of [[91,0],[0,-181],[NaN,0],[0,null],['',57]]) assert.ok(!validSite(...pair));
  for (const pair of [[0,0],[90,-180],[-90,180]]) {
    assert.ok(validSite(...pair));
    assert.ok(skyAt(utc,...pair).stars.every(Number.isFinite));
  }
});

// Astropy 7.1 get_body + AltAz, geodetic sea level, no atmospheric refraction.
test('Topocentric Sun and Moon agree with independent positions on both hemispheres', () => {
  for (const [lat,lon,iso,az,alt,maz,malt,fraction] of [
    [32,120,'2026-07-14T14:00Z',326.46806,-28.50268,325.09171,-25.69273,0],
    [-33.8688,151.2093,'2026-12-21T03:00Z',301.1014,72.02225,85.19872,-35.76309,.88],
    [51.5,-.12,'2026-06-29T23:10Z',347.18354,-14.37945,167.90919,9.45939,1],
    [40.71,-74.01,'2026-03-23T20:00Z',237.27987,33.78509,129.94872,69.82042,.28],
    [69.65,18.96,'2026-06-20T22:00Z',349.4754,3.45008,271.29455,2.44112,.4],
    [31.23,121.47,'2026-09-18T12:00Z',290.15078,-26.67191,215.75926,19.54727,.46],
  ]) {
    const {sun,moon} = skyAt(Date.parse(iso),lat,lon);
    close(sun.azimuth,az,.01); close(sun.altitude,alt,.01);
    close(moon.azimuth,maz,.01); close(moon.altitude,malt,.01);
    assert.equal(sun.up,alt>0);
    assert.equal(moon.up,malt>0);
    close(moon.illumination,fraction,.015);
    for (const body of [sun,moon]) close(body.radius/DEG,.26,.035);
    assert.ok(moon.direction.reduce((sum,v,i)=>sum-v*moon.frame[i],0)>.97);
  }
});

test('Stick yaw pivots about the leaned head and preserves pitch, roll and stereo', () => {
  const origin = {x:1,y:.5,z:-1}, head = {x:1.1,y:.54,z:-1.2};
  const roll = [0,1,0,-1,0,0,0,0,1];
  const tracked = multiply(roll,viewRotation(.3,.6));
  const [a,b,c,d,e,f,g,h,i] = tracked;
  const matrix = [a,b,c,0, d,e,f,0, g,h,i,0, 0,0,0,1];
  for (const angle of [90*DEG,-60*DEG]) {
    const anchor = turnAnchor(origin,head,angle);
    const expected = multiply(roll,viewRotation(.3+angle,.6));
    const pair = [-.032,.032].map(offset => {
      const position = {x:head.x+a*offset,y:head.y+d*offset,z:head.z+g*offset};
      const xrView = {transform:{inverse:{matrix},position}};
      const camera = cameraForEye(xrView,null,anchor,'seated',viewRotation(angle,0));
      camera.view.forEach((v,k)=>close(v,expected[k],1e-6));
      return camera;
    });
    const centre = pair[0].eye.map((v,k)=>(v+pair[1].eye[k])/2);
    close(centre[0],.1,1e-6);
    close(centre[1],eyeHeight+.04,1e-6);
    close(centre[2],-.2,1e-6);
    const [x,y,z] = rotate(pair[0].view,...pair[1].eye.map((v,k)=>v-pair[0].eye[k]));
    close(x,.064,1e-6); close(y,0,1e-6); close(z,0,1e-6);
  }
});

test('Grass covers the foreground and reaches the distant ground in every direction', () => {
  const {vertices} = makeMeadow();
  const bands = [[.4,2],[2,7],[7,12],[12,18],[18,23],[23,24]];
  const coverage = bands.map(()=>new Set());
  for (let i=0;i<vertices.length;i+=7) {
    if (vertices[i+1] < .1 || vertices[i+6] <= 0) continue;
    const x = vertices[i], z = vertices[i+2], r = Math.hypot(x,z);
    const band = bands.findIndex(([lo,hi])=>r>=lo && r<hi);
    if (band>=0) coverage[band].add(Math.floor((Math.atan2(x,-z)+Math.PI)/(15*DEG)));
  }
  coverage.forEach((sectors,i)=>assert.equal(sectors.size,24,'Missing grass at '+bands[i]+' m'));
});

test('Frustum culling retains all visible grass under asymmetric projections and head roll', () => {
  const {groups,indices,vertices} = makeMeadow();
  const projection = perspective(100*DEG,1.04);
  const roll = [0,1,0,-1,0,0,0,0,1];
  for(let k=0;k<12;k++) {
    const view = multiply(k%2 ? roll : viewRotation(0,0),viewRotation(k*.58,(k-5)*.26));
    const eye = [Math.sin(k)*.16, k%3 ? .17+k*.02 : eyeHeight, Math.cos(k)*.21];
    projection[8]=.15*Math.sin(k);
    projection[9]=.09*Math.cos(k);
    const ranges = visibleRanges(groups,view,projection,eye);
    for(const group of groups) {
      if (ranges.some(r=>r.first<=group.first && group.first<r.first+r.count)) continue;
      for (let j=group.first; j<group.first+group.count; j+=7) {
        const n = indices[j]*7;
        const [x,y,z] = rotate(view,vertices[n]-eye[0],vertices[n+1]-eye[1],vertices[n+2]-eye[2]);
        assert.ok(z>=0 || Math.abs(x*projection[0]+z*projection[8])>-z ||
          Math.abs(y*projection[5]+z*projection[9])>-z);
      }
    }
  }
});
