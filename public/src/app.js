import {createRenderer, defaultSharpness} from './renderer.js';
import {DEG, clamp, heightForPosture, perspective, planetNames, rotate, viewRotation} from './sky.js';
import {pickMarker} from './overlays.js';
import {Observation, bearing, coordinates, createLocator, readSite} from './observation.js';
import {enterVR} from './xr.js';
import {defaultQuality, previewRatio} from './resolution.js';
import {startSound} from './sound.js';

const id = name => document.getElementById(name);
const canvas = id('world');
const defaults = {
  exposure: 1, galaxy: 1, stars: 1, sharpness: defaultSharpness, chroma: 1, twinkle: 1,
  posture: 'seated', quality: defaultQuality, naked: false, meteors: false,
  constellations: false, overlayMode: 'constellations', // Keep the original saved A switch.
  fireflies: true, flatHorizon: false, denoise: 1, sound: true,
};
const settings = {...defaults};
const storageKey = 'starry-sky.1';
const inputs = [...document.querySelectorAll('#panel input[type=range]:not(#time), #panel input[type=checkbox], #panel select')];
const checkboxes = inputs.filter(input => input.type === 'checkbox');
const overlayMode = id('overlayMode');
const pointing = new Map();
let renderer, immersive = false, running = false, stopSound, toastTimer;
let yaw, pitch, fov, lastYaw, tracked, touchDistance = 0, tap = null;
let viewport, lastDraw = -100;

function toast(message) {
  clearTimeout(toastTimer);
  id('toast').textContent = message;
  id('toast').classList.add('show');
  toastTimer = setTimeout(() => id('toast').classList.remove('show'), 2500);
}

const observation = new Observation(readSite());
const locator = createLocator(observation, syncLocation);
const latitude = id('latitude'), longitude = id('longitude');
const time = id('time');
let lastMinute;

function syncLocation(replaceFields) {
  if (replaceFields) {
    latitude.value = observation.site.latitude;
    longitude.value = observation.site.longitude;
  }
  id('locate').disabled = locator.pending;
  id('geoStatus').classList.remove('invalid');
  id('geoStatus').textContent = locator.message;
  syncObservation();
}

function syncObservation() {
  const {site,source,sky,clock,mode,minutes,date,live,offset,zone,utc} = observation;
  lastMinute = Math.floor(utc/60000);
  const {sun,moon} = sky;
  const month = Number(date.slice(5,7));
  const season = ['冬','春','夏','秋'][(Math.floor(month%12/3)+(site.latitude < 0 ? 2 : 0))%4];
  const title = sun.altitude > 7 ? '白昼晴空' : sun.altitude > -12
    ? (sun.azimuth < 180 ? '晨光初现' : '落日余晖')
    : moon.up && moon.illumination > .15 ? '月夜星河' : (Math.abs(site.latitude)<10 ? '赤道' : season+'夜') + '星河';
  id('sceneTitle').textContent = title;
  document.body.classList.toggle('sunlit',sun.altitude > -6);
  id('siteLabel').querySelector('span').textContent = source === 'sample'
    ? (locator.pending ? '正在定位' : '示例位置') : coordinates(site.latitude,site.longitude,1);
  id('day').textContent = date.replaceAll('-','.');
  id('hour').textContent = clock;
  id('mode').textContent = mode;
  id('bodyIcon').setAttribute('href',sun.up ? '#sun' : '#moon');
  id('bodyLabel').textContent = sun.up ? bearing(sun) : moon.up ? '月面 ' + Math.round(moon.illumination*100) + '%' : '无月光';
  id('now').setAttribute('aria-pressed',String(live));
  id('timeValue').textContent = mode + ' · ' + clock + '  ' + offset;
  id('timeValue').title = zone;
  if (document.activeElement !== id('date')) id('date').value = date;
  time.value = minutes;
  time.setAttribute('aria-valuetext',clock);
  for (const [key,body] of [['findSun',sun],['findMoon',moon]]) {
    const button = id(key);
    button.querySelector('span').textContent = bearing(body);
    button.disabled = !body.up;
    button.title = body.up ? '转向' + (key === 'findSun' ? '太阳' : '月亮') + ' · 方位角 ' + Math.round(body.azimuth) + '°' : '位于地平线下';
  }
}

function restoreTime() {
  observation.now();
  syncObservation();
}
function lookAt(body, degrees) {
  if (!body.up) return;
  tracked = null;
  yaw = (body.azimuth-180)*DEG;
  pitch = body.altitude*DEG;
  fov = degrees*DEG;
  compass();
  id('panel').close();
  if (body.altitude < 12 && !settings.flatHorizon) toast('若被山遮挡，可在设置中开启「隐藏远山」');
}
id('findSun').onclick = () => lookAt(observation.sky.sun,22);
id('findMoon').onclick = () => lookAt(observation.sky.moon,5);
id('now').onclick = restoreTime;
id('locate').onclick = locator.locate;
time.oninput = () => { observation.setLocal(time.valueAsNumber); syncObservation(); };
id('date').onchange = e => {
  if (e.target.validity.valid && e.target.value) observation.setLocal(observation.minutes,e.target.value);
  e.target.value = observation.date;
  syncObservation();
};
for (const input of [latitude,longitude]) {
  input.oninput = () => {
    locator.cancel();
    id('locate').disabled = false;
    const valid = latitude.validity.valid && longitude.validity.valid;
    id('geoStatus').classList.toggle('invalid',!valid);
    id('geoStatus').textContent = valid ? '按回车或移开焦点应用' : '请填写有效经纬度，当前观测位置未变';
  };
  input.onchange = () => locator.manual(latitude.valueAsNumber,longitude.valueAsNumber);
  input.onkeydown = e => { if (e.key === 'Enter') input.blur(); };
}
id('panel').addEventListener('close',() => {
  syncLocation(true);
  if (settings.constellations && settings.overlayMode === 'planets') toast(overlayHint());
});
syncLocation(true);
locator.locate();

// Both panels use the same slider limits, increments and display units.
const timeRange = {
  key:'time', label:'观测时间',
  format:() => observation.label,
  fraction:() => observation.minutes/1439,
  valueAt:t => Math.round(clamp(t,0,1)*1439),
};
const ranges = inputs.filter(input => input.type === 'range').map(input => {
  const unit = 100, key = input.id;
  const min = Number(input.min), max = Number(input.max), step = Number(input.step) || 1;
  return {
    key, input, label: input.labels[0].textContent, unit,
    format: () => Math.round(settings[key]*unit) + '%',
    fraction: () => (settings[key]*unit - min)/(max-min),
    valueAt: t => (min + Math.round(clamp(t,0,1)*(max-min)/step)*step)/unit,
  };
});

function readControls() {
  for (const {input,key,unit,format} of ranges) {
    settings[key] = input.valueAsNumber / unit;
    input.parentElement.querySelector('output').textContent = format();
  }
  for (const input of checkboxes) settings[input.id] = input.checked;
  settings.overlayMode = overlayMode.value;
  settings.posture = id('posture').value;
  if (settings.quality !== id('quality').value) {
    settings.quality = id('quality').value;
    if (renderer && !immersive) resize();
  }
  if (settings.denoise > 0) settings.lastDenoise = settings.denoise;
  id('denoiseSwitch').setAttribute('aria-checked', String(settings.denoise > 0));
  saveSettings();
}

function saveSettings() {
  try { localStorage.setItem(storageKey, JSON.stringify(settings)); } catch { /* private browsing */ }
}

function toggleCheckbox(key) {
  // Leave continuous thumbstick values alone while toggling in VR.
  settings[key] = !settings[key];
  id(key).checked = settings[key];
  saveSettings();
}

function cycleOverlay(step) {
  const count = overlayMode.length;
  overlayMode.selectedIndex = (overlayMode.selectedIndex + step % count + count) % count;
  settings.overlayMode = overlayMode.value;
  saveSettings();
}

function overlayHint() {
  const mode = overlayMode.selectedOptions[0].text;
  if (!settings.constellations) return mode + ' · 按 A 显示';
  if (settings.overlayMode !== 'planets') return mode + '叠加';
  const highest = observation.sky.planets.reduce((a,b) => a.altitude > b.altitude ? a : b);
  return highest.up ? '行星 · ' + planetNames[highest.id] + '  ' + bearing(highest) : '行星 · 当前都在地平线下';
}

function applyControls(values) {
  const state = {...defaults, ...values};
  for (const {input,key,unit} of ranges) {
    input.value = (Number.isFinite(state[key]) ? state[key] : defaults[key]) * unit;
  }
  for (const input of checkboxes) input.checked = state[input.id] === true;
  for (const key of ['posture','quality','overlayMode']) {
    id(key).value = state[key];
    if (!id(key).value) id(key).value = defaults[key];
  }
  settings.lastDenoise = state.lastDenoise > 0 && state.lastDenoise <= 1 ? state.lastDenoise : defaults.denoise;
  setSound(state.sound !== false);
  readControls();
}
function toggleDenoise() {
  settings.denoise = settings.denoise > 0 ? 0 : settings.lastDenoise;
  applyControls(settings);
}
try {
  const saved = JSON.parse(localStorage.getItem(storageKey));
  // Old versions automatically saved 'max' or 'high' even on a first visit.
  // Both now use the default. Preserve an explicit preference for performance.
  if (saved?.quality === 'smooth') saved.quality = '2k';
  // v1.4.0 saved 80% automatically and had no sound preference. Once sound
  // is saved, an explicit choice of 80% must survive all future reloads.
  if (saved?.sharpness === .8 && saved.sound == null) saved.sharpness = defaultSharpness;
  // Up to v1.5 even a first visit saved 'lying'. The new fireflies setting
  // marks the upgrade so a subsequent choice to lie down is remembered.
  if (saved?.posture === 'lying' && saved.fireflies == null) saved.posture = defaults.posture;
  applyControls(saved);
  id('xr-details').textContent = localStorage.getItem('starry-sky.xr-report') || '';
} catch { applyControls(defaults); }
for (const input of inputs) input.addEventListener('input', readControls);
id('denoiseSwitch').onclick = toggleDenoise;
function restoreDefaults() {
  applyControls(defaults);
  observation.now();
  syncLocation(true);
}
id('resetAll').onclick = () => { restoreDefaults(); home(); };

const directions = ['N','NE','E','SE','S','SW','W','NW'];
const ticks = Array.from({length: 33}, () => {
  const tick = document.createElement('i');
  tick.append(document.createElement('span'));
  id('scale').append(tick);
  return tick;
});
function compass() {
  if (lastYaw === yaw) return;
  lastYaw = yaw;
  const heading = (180 + yaw/DEG) / 5;
  ticks.forEach((tick,i) => {
    const step = Math.floor(heading) + i - 16;
    tick.style.left = (50 + (step-heading)*3.55) + '%';
    tick.className = step%9===0 ? 'major' : step%3===0 ? 'middle' : '';
    tick.firstChild.textContent = step%9===0 ? directions[((step/9)%8+8)%8] : '';
  });
}

function home() {
  tracked = null;
  const portrait = innerWidth/innerHeight < .95;
  yaw = -9 * DEG;
  pitch = (portrait ? 27 : 18.5) * DEG;
  fov = (portrait ? 82 : 61) * DEG;
  compass();
}
home();

function resize() {
  const dpr = previewRatio(settings.quality,innerWidth,innerHeight,devicePixelRatio);
  const width = Math.round(innerWidth*dpr), height = Math.round(innerHeight*dpr);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  viewport = {x:0, y:0, width, height, pixelRatio:dpr};
}
window.addEventListener('resize', () => { if (!immersive) resize(); });

function preview(now) {
  if (immersive || !renderer) { running = false; return; }
  // Let the headset compositor own the frame loop during an immersive session.
  window.requestAnimationFrame(preview);
  if (now-lastDraw < 1000/65 && !pointing.size) return;
  lastDraw = now;
  const projection = perspective(fov, viewport.width/viewport.height);
  const eye = [0,heightForPosture(settings.posture),0];
  observation.tick();
  if (lastMinute !== Math.floor(observation.utc/60000)) syncObservation();
  // Sidereal drift is noticeable within seconds at planetary magnification.
  // Follow the selected direction until the user pans or resets the view.
  if (tracked) {
    const sky = observation.sky;
    const target = tracked.radius ? sky.planets.find(p=>p.id===tracked.id) : tracked;
    const [x,y,z] = rotate(sky.stars,...target.anchor);
    if (y <= 0) tracked = null;
    else {
      yaw = Math.atan2(x,-z);
      pitch = Math.atan2(y,Math.hypot(x,z));
      compass();
    }
  }
  renderer.draw({view:viewRotation(yaw,pitch), projection, eye, viewport}, now/1000, settings, observation.sky);
}

function startPreview() {
  resize();
  if (!running && renderer) { running = true; window.requestAnimationFrame(preview); }
}

function zoom(factor) { fov = clamp(fov*factor, .08*DEG, 102*DEG); }
function turn(dx,dy) {
  tracked = null;
  yaw = (yaw + dx) % (2*Math.PI);
  pitch = clamp(pitch + dy, -Math.PI/2, Math.PI/2);
  compass();
}
function distance() {
  const [a,b] = pointing.values();
  return Math.hypot(a.x-b.x, a.y-b.y);
}
canvas.onpointerdown = e => {
  if (e.button !== 0) return;
  canvas.setPointerCapture(e.pointerId);
  pointing.set(e.pointerId, {x:e.clientX, y:e.clientY});
  tap = pointing.size === 1 ? {x:e.clientX, y:e.clientY} : null;
  if (pointing.size === 2) touchDistance = distance();
};
canvas.onpointermove = e => {
  const last = pointing.get(e.pointerId);
  if (!last) return;
  const x = e.clientX, y = e.clientY;
  pointing.set(e.pointerId, {x,y});
  if (tap && Math.hypot(x-tap.x,y-tap.y) > 5) tap = null;
  if (pointing.size === 1) {
    const speed = 2*Math.tan(fov/2)/innerHeight;
    turn((last.x-x)*speed,(y-last.y)*speed);
  } else if (pointing.size === 2) {
    const d = distance();
    if (d && touchDistance) zoom(touchDistance/d);
    touchDistance = d;
  }
};
canvas.onpointerup = e => {
  if (pointing.has(e.pointerId) && tap) {
    if (document.body.classList.contains('clean')) clean(false);
    else if (settings.constellations) {
      const focal = innerHeight/(2*Math.tan(fov/2));
      const object = pickMarker(settings.overlayMode,observation.sky,viewRotation(yaw,pitch),focal,
        e.clientX-innerWidth/2,e.clientY-innerHeight/2);
      if (object) {
        tracked = object;
        const degrees = object.radius ? .08 : (object.major ?? 300)/60 * 2.5;
        fov = Math.max(.08,degrees*Math.max(1,innerHeight/innerWidth))*DEG;
      }
    }
  }
  pointing.delete(e.pointerId);
  tap = null;
};
canvas.onlostpointercapture = e => pointing.delete(e.pointerId);
canvas.onpointercancel = canvas.onlostpointercapture;
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  zoom(Math.exp(clamp(e.deltaY * (e.deltaMode ? .03 : .0012), -.44, .44)));
}, {passive: false});

function clean(hide) {
  document.body.classList.toggle('clean', hide);
  document.querySelector('.hud').inert = hide;
  if (hide) { canvas.focus(); toast('轻点画面恢复界面'); }
  else id('toast').classList.remove('show');
}
id('home').onclick = home;
id('clean').onclick = () => clean(true);
id('preview').onclick = () => { id('help').close(); clean(true); };
id('settings').onclick = () => { id('panel').showModal(); id('panel').scrollTop = 0; };
id('siteLabel').onclick = id('clockLabel').onclick = id('settings').onclick;
id('about').onclick = () => { id('panel').close(); id('info').showModal(); };
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.querySelector('.close').onclick = () => dialog.close();
  dialog.onclick = e => {
    if (e.target !== dialog) return;
    const b = dialog.getBoundingClientRect();
    if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) dialog.close();
  };
}
function icon(button, name, text) {
  button.querySelector('use').setAttribute('href', '#' + name);
  button.setAttribute('aria-label', text);
  button.title = text;
}
id('fullscreen').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch { toast('当前浏览器不支持全屏'); }
};
document.addEventListener('fullscreenchange', () => {
  const active = !!document.fullscreenElement;
  icon(id('fullscreen'), active ? 'shrink' : 'expand', active ? '退出全屏 (F)' : '全屏 (F)');
});
if (!document.fullscreenEnabled) id('fullscreen').style.display = 'none';
function setSound(enabled) {
  const button = id('sound');
  settings.sound = enabled;
  if (enabled && renderer && !stopSound) {
    try { stopSound = startSound(); }
    catch { settings.sound = false; toast('浏览器无法播放自然声'); }
  } else if (!enabled && stopSound) {
    stopSound();
    stopSound = null;
  }
  icon(button, settings.sound ? 'volume' : 'mute', settings.sound ? '关闭自然声' : '开启自然声');
  button.setAttribute('aria-pressed', String(settings.sound));
  return settings.sound === enabled;
}
function toggleSound() {
  const ok = setSound(!settings.sound);
  saveSettings();
  return ok;
}
id('sound').onclick = toggleSound;

const xrControls = {
  observation, locator, ranges:[timeRange,...ranges], toggleDenoise, toggleSound, toggleCheckbox, cycleOverlay, overlayHint,
  overlayOptions:Array.from(overlayMode.options, option => [option.value,option.text]),
  qualityOptions:Array.from(id('quality').options, option => [option.value,option.text]),
  commit: () => applyControls(settings),
  restore: restoreDefaults,
};

window.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || immersive || document.querySelector('dialog[open]')) return;
  const step = fov/22;
  switch (e.key.toLowerCase()) {
    case 'arrowleft': turn(-step,0); break;
    case 'arrowright': turn(step,0); break;
    case 'arrowup': turn(0,step); break;
    case 'arrowdown': turn(0,-step); break;
    case '=': case '+': zoom(.9); break;
    case '-': zoom(1.1); break;
    case 'a':
      if (!e.repeat) {
        toggleCheckbox('constellations');
        if (settings.constellations && settings.overlayMode === 'planets') toast(overlayHint());
        else id('toast').classList.remove('show');
      }
      break;
    case '[': case ']':
      if (!e.repeat) {
        cycleOverlay(e.key === ']' ? 1 : -1);
        toast(overlayHint());
      }
      break;
    case 'h': clean(!document.body.classList.contains('clean')); break;
    case 'escape': clean(false); break;
    case 'f': id('fullscreen').click(); break;
    case 'r': home(); break;
    case 't': restoreTime(); break;
    default: return;
  }
  e.preventDefault();
});

function help(text) {
  id('reason').textContent = text;
  id('help').showModal();
}
let supported;
async function detectXR() {
  try { supported = await navigator.xr?.isSessionSupported('immersive-vr'); }
  catch { supported = undefined; }
}
detectXR();
navigator.xr?.addEventListener('devicechange', detectXR);
id('enter').onclick = async () => {
  if (!window.isSecureContext) return help('当前连接不支持沉浸式 VR。');
  if (!navigator.xr) return help('当前浏览器不支持沉浸式 WebXR。');
  if (supported === false) return help('当前浏览器没有可用的 VR 头显。');
  id('enter').disabled = true;
  try {
    await enterVR(renderer, settings, active => {
      immersive = active;
      if (!active) {
        applyControls(settings);
        syncLocation(true);
        startPreview();
        id('enter').disabled = false;
      }
    }, ({resolution,fps,scale,quality}) => {
      const rate = fps ? ' · ' + fps.toFixed(1) + ' 帧/秒' : '';
      const report = '上次 VR 目标 ' + quality.toUpperCase() + ' · ' + Number(scale.toFixed(2)) + '× · 实际单眼 ' + resolution + rate;
      id('xr-details').textContent = report;
      try { localStorage.setItem('starry-sky.xr-report', report); } catch { /* session only */ }
    }, xrControls);
  } catch (error) {
    id('enter').disabled = false;
    if (error.name === 'NotSupportedError') help('当前浏览器没有可用的 VR 头显。');
    else if (error.name === 'SecurityError' || error.name === 'NotAllowedError') help('需要允许浏览器访问虚拟现实设备。');
    else { console.warn(error); help('无法启动 VR，请检查设备或尝试 2K 分辨率。'); }
  }
};

canvas.addEventListener('webglcontextlost', e => {
  e.preventDefault();
  renderer = null;
  document.body.classList.remove('ready');
  id('loading').textContent = '正在恢复图形环境';
});
canvas.addEventListener('webglcontextrestored', () => location.reload());

async function cacheForOffline() {
  // A previous worker can satisfy serviceWorker.ready during an upgrade.
  const script = new URL('../sw.js?v=2.4.3',import.meta.url);
  const registration = await navigator.serviceWorker.register(script, {updateViaCache:'none'});
  const worker = registration.installing || registration.waiting || registration.active;
  if (!worker || worker.scriptURL !== script.href) throw Error('离线版本尚未更新');
  await new Promise((resolve,reject) => {
    function changed() {
      if (worker.state !== 'activated' && worker.state !== 'redundant') return;
      worker.removeEventListener('statechange',changed);
      if (worker.state === 'activated') resolve();
      else reject(Error('离线缓存未完成'));
    }
    worker.addEventListener('statechange',changed);
    changed();
  });
  for (const file of ['../data/milkyway-16k.png','../data/constellations.js','../data/deep-sky.js','./xr-panel.js','./resolution.js','./meteors.js',
    './observation.js','./overlays.js','./celestial.js','../data/nebulae.webp',
    '../vendor/astronomy.js','../vendor/tz.js','../data/lroc_color_2k.jpg']) {
    if (!await caches.match(new URL(file,import.meta.url))) throw Error('离线资源尚未载入');
  }
}

try {
  renderer = await createRenderer(canvas);
  setSound(settings.sound);
  id('map-detail').textContent = renderer.lightWidth ? '银河亮度图 ' + (renderer.lightWidth/1024) + 'K' : '银河 · 兼容模式';
  startPreview();
  requestAnimationFrame(() => {
    document.body.classList.add('ready');
    id('enter').disabled = false;
  });
  if ('serviceWorker' in navigator) {
    cacheForOffline()
      .then(() => { id('offline').textContent = '星空已缓存，可在本浏览器离线打开相同地址。'; })
      .catch(() => { id('offline').textContent = '当前连接无法离线缓存，观星不受影响。'; });
  }
} catch (error) {
  console.error(error);
  id('loading').textContent = '星空加载失败 · ' + error.message;
}
