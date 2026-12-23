import {createPanelSurface} from './renderer.js';
import {bearing, coordinates, validSite} from './observation.js';

const width = 1200, height = 832, pixelsPerMeter = 800;

// Touch Plus reuses buttons 4 and 5 for X/Y on the left and A/B on the right.
function controllerButton(sources = [], hand, index) {
  for (const source of sources) {
    if (source.handedness !== hand || source.hand) continue;
    const button = source.gamepad?.buttons?.[index];
    if (button) return button;
  }
}
export const isDown = button => !!button?.pressed || button?.value >= .5;
const isLeftController = source => source?.handedness === 'left' && !source.hand;

// Some runtimes report both a squeeze event and xr-standard button 1.
// Latch their union per hand, including short taps between rendered frames.
export function gripSteps(session) {
  const left = {step:-1}, right = {step:1};
  let steps = 0;
  function change(grip,key,down) {
    if (down && !grip.event && !grip.button && session.visibilityState === 'visible') steps += grip.step;
    grip[key] = down;
  }
  function squeeze({type,inputSource}) {
    if (inputSource.hand) return;
    const hand = inputSource.handedness;
    if (hand === 'left' || hand === 'right') change(hand === 'left' ? left : right,'event',type === 'squeezestart');
  }
  session.addEventListener('squeezestart',squeeze);
  session.addEventListener('squeezeend',squeeze);
  session.addEventListener('inputsourceschange', e => {
    for (const source of e.removed || []) {
      if (!source.hand && source.handedness === 'left') left.event = left.button = false;
      if (!source.hand && source.handedness === 'right') right.event = right.button = false;
    }
  });
  session.addEventListener('visibilitychange', () => { steps = 0; });
  return () => {
    change(left,'button',isDown(controllerButton(session.inputSources,'left',1)));
    change(right,'button',isDown(controllerButton(session.inputSources,'right',1)));
    const delta = steps;
    steps = 0;
    return delta;
  };
}

// Freeze the viewer's orientation at open time, including roll for a reclining
// viewer. Both the eye projections and ray tests use this same rigid transform.
export function placePanel(viewer, down = 0) {
  const panel = new Float32Array(viewer);
  for (let i=0; i<3; i++) panel[12+i] -= 1.32*panel[8+i] + down*panel[4+i];
  return panel;
}

export function panelPoint(panel, ray) {
  const x = ray[12]-panel[12], y = ray[13]-panel[13], z = ray[14]-panel[14];
  const along = (i, a,b,c) => a*panel[i] + b*panel[i+1] + c*panel[i+2];
  // A target ray travels along its local -Z. Keep off-canvas coordinates
  // during a drag so both ends of a slider are easy to reach.
  const facing = along(8,ray[8],ray[9],ray[10]);
  if (facing < .001) return null;
  const t = along(8,x,y,z)/facing;
  if (t < 0) return null;
  const a = x-t*ray[8], b = y-t*ray[9], c = z-t*ray[10];
  return {x:width/2 + pixelsPerMeter*along(0,a,b,c), y:height/2 - pixelsPerMeter*along(4,a,b,c)};
}

const ink = '#edf5ff', accent = '#addbff', muted = '#afc4db';
function box(ctx,x,y,w,h,r,fill,stroke) {
  ctx.beginPath();
  ctx.roundRect(x,y,w,h,r);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.lineWidth = 2;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
}

function text(ctx,value,x,y,size,color = ink,align = 'left') {
  ctx.font = size + 'px Arial,StarText,"Microsoft YaHei",sans-serif';
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(value,x,y);
}

// Construct hit regions alongside the controls so drawing and picking cannot
// drift apart. Only changes in values or hover targets repaint the texture.
function paint(ctx, settings, controls, actions, hover, status, editor) {
  const targets = [];
  const {observation,locator} = controls;
  function region(id,x,y,w,h,click,slide) {
    targets.push({id,x,y,w,h,click,slide});
    return hover.includes(id);
  }
  ctx.clearRect(0,0,width,height);
  const sky = ctx.createLinearGradient(0,0,width,height);
  sky.addColorStop(0,'#12253cf7');
  sky.addColorStop(1,'#060f1ef7');
  box(ctx,2,2,width-4,height-4,38,sky,'#6783a1');
  const mark = document.querySelector('.brand img');
  if (mark.naturalWidth) ctx.drawImage(mark,42,30,56,56);
  text(ctx,editor ? '位置与时间' : '观星设置',112,61,39);
  const close = region('close',1072,14,96,90,actions.close);
  box(ctx,1086,25,68,68,34,close ? '#456482' : '#ffffff12');
  text(ctx,'×',1120,60,46,ink,'center');
  ctx.fillStyle = '#bddeff38';
  ctx.fillRect(48,116,1104,2);
  ctx.fillRect(599,150,2,545);
  ctx.fillRect(48,728,1104,2);

  function button(id,label,x,w,click,primary = false,y = 780,size = 28) {
    const hot = region(id,x,y-40,w,80,click);
    box(ctx,x,y-34,w,68,24,primary ? (hot ? '#fff' : '#dcedff') : (hot ? '#33506b' : '#ffffff10'));
    text(ctx,label,x+w/2,y+1,size,primary ? '#0e2034' : accent,'center');
  }
  if (editor) {
    text(ctx,'西经、南纬请用负数',1035,61,26,muted,'right');
    for (const [key,title,x] of [['longitude','经度 ±180°',52],['latitude','纬度 ±90°',320]]) {
      const selected = editor.field === key;
      const hot = region(key,x,135,246,126,() => actions.field(key));
      text(ctx,title,x+8,164,26,muted);
      box(ctx,x,189,246,68,16,selected ? '#254664' : '#ffffff0b',hot ? ink : selected ? accent : '#435873');
      text(ctx,editor[key] || '—',x+123,224,33,selected ? accent : ink,'center');
    }
    text(ctx,editor.error || (editor.edited ? '编辑后请点「应用位置」' : locator.message),56,292,23,editor.error ? '#ffbd92' : muted);
    button('locate',locator.pending ? '定位中' : '获取',52,190,actions.locate,false,361);
    button('apply','应用位置',260,306,actions.apply,true,361);
    text(ctx,'观测时间',56,450,30);
    text(ctx,observation.mode+' · '+observation.offset,562,450,25,accent,'right');
    text(ctx,observation.date+'   '+observation.clock,310,508,40,ink,'center');
    button('prev','前一天',52,152,() => observation.changeDay(-1),false,579);
    button('now','回到现在',218,182,() => observation.now(),false,579);
    button('next','后一天',414,152,() => observation.changeDay(1),false,579);
    const {sun,moon} = observation.sky;
    text(ctx,'太阳  '+bearing(sun),56,659,25,muted);
    text(ctx,'月亮  '+bearing(moon),323,659,25,muted);
    for (const [index,label] of ['1','2','3','4','5','6','7','8','9','±','0','.'].entries()) {
      button('num'+index,label,644+(index%3)*172,160,() => actions.key(label),false,194+Math.floor(index/3)*116,36);
    }
    button('erase','退格',644,244,() => actions.key('退格'),false,658);
    button('clear','清空',904,244,() => actions.key('清空'),false,658);
    text(ctx,'左摇杆按下回到现在  ·  拨动可跨日预览',54,781,25,muted);
    button('settings','返回设置',932,220,actions.back,true);
    return targets;
  }
  const {latitude,longitude} = observation.site;
  const location = observation.source === 'sample' ? (locator.pending ? '正在定位' : '示例位置') : coordinates(latitude,longitude);
  button('site','位置与时间    ·    '+location+'    ›',438,612,actions.location,false,59,27);
  function toggle(key,label,y,on,click,x=628,w=536) {
    const hot = region(key,x,y-32,w,64,click);
    const track = x+w-110;
    if (hot) box(ctx,x+4,y-32,w-8,64,18,'#80bfff26');
    text(ctx,label,x+22,y,30,hot ? accent : ink);
    box(ctx,track,y-22,86,44,22,on ? accent : '#435873',hot ? ink : null);
    box(ctx,track+(on ? 48 : 6),y-16,32,32,16,on ? '#102840' : ink);
  }
  let row = 0;
  for (const range of controls.ranges) {
    const noise = range.key === 'denoise';
    const x = noise ? 650 : 60, y = noise ? 162 : 162 + 82*row++;
    const trackY = y + (noise ? 46 : 37);
    if (noise) toggle('noise',range.label,y,settings.denoise>0,controls.toggleDenoise);
    else text(ctx,range.label,x,y,30);
    text(ctx,noise && !settings.denoise ? '已关' : range.format(),x+(noise?380:490),y,30,accent,'right');
    const hot = region(range.key,x-24,noise ? y+33 : trackY-27,538,noise?43:54,null,
      px => actions.slide(range,(px-x)/490));
    const length = 490*range.fraction();
    box(ctx,x,trackY-4,490,8,4,'#485d76');
    if (length > 0) box(ctx,x,trackY-4,length,8,4,accent);
    if (hot) box(ctx,x+length-25,trackY-25,50,50,25,'#86cfff55');
    box(ctx,x+length-14,trackY-14,28,28,14,hot ? '#fff' : accent);
  }
  toggle('meteors','流星雨',272,settings.meteors,() => controls.toggleCheckbox('meteors'),628,276);
  toggle('naked','仅看亮星',272,settings.naked,() => controls.toggleCheckbox('naked'),904,260);
  const mode = controls.overlayOptions.find(([value]) => value === settings.overlayMode)[1];
  toggle('constellations',mode+'叠加',340,settings.constellations,() => controls.toggleCheckbox('constellations'),628,276);
  toggle('sound','自然声',340,settings.sound,actions.sound,904,260);
  toggle('flatHorizon','隐藏远山',408,settings.flatHorizon,() => controls.toggleCheckbox('flatHorizon'),628,276);
  toggle('fireflies','萤火虫',408,settings.fireflies,() => controls.toggleCheckbox('fireflies'),904,260);

  function choices(key,title,y,options,start=645,width=500) {
    if (title) text(ctx,title,start+5,y,30);
    const w = width/options.length;
    options.forEach(([value,label],i) => {
      const x = start+i*w;
      const hot = region(key+value,x,y+29,w,76,() => actions.choose(key,value));
      const selected = settings[key] === value;
      box(ctx,x+5,y+32,w-10,70,17,selected ? '#254664' : '#ffffff0b',hot ? ink : selected ? accent : '#435873');
      text(ctx,label,x+w/2,y+68,28,selected ? accent : ink,'center');
    });
  }
  choices('posture','观看姿势',468,[['lying','平躺 · 23.5 cm'],['seated','坐姿 · 85 cm']]);
  choices('quality','双眼分辨率',600,controls.qualityOptions);
  text(ctx,status,1140,600,23,muted,'right');
  button('defaults','恢复默认',48,198,controls.restore);
  button('reset','重置高度',264,198,actions.reset);
  choices('overlayMode','',712,controls.overlayOptions,476,442);
  button('back','返回星空',932,220,actions.close,true);
  return targets;
}

export function createXRPanel(gl,session,space,settings,controls,reset) {
  const {observation,locator} = controls;
  const readGrips = gripSteps(session);
  const surface = createPanelSurface(gl);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const pointers = new Float32Array(4).fill(-40);
  let open = false, placement, viewer, hintUntil, aPressed = false, bPressed = false;
  let leftSelect;
  let dirty = true, targets = [], hover = [], drag, warning = '', detail = '';
  let editor, lastLabel, lastSite, lastMessage;
  let lastLive = observation.live, lastUtc = observation.utc, timeHint = '', modeHint = '', lastHint = 0;
  document.fonts.load('30px StarText','观星设置').then(() => { dirty = true; }).catch(()=>{});

  function finishDrag() {
    if (drag) controls.commit();
    drag = null;
  }
  function toggle() {
    finishDrag();
    open = !open;
    placement = open && viewer ? placePanel(viewer) : null;
    dirty = true;
    hintUntil = 0;
    timeHint = modeHint = '';
    editor = null;
    targets = [];
    warning = '';
  }
  const actions = {
    close: toggle,
    reset() { reset(); toggle(); },
    location() {
      const {latitude,longitude} = observation.site;
      editor = {latitude:String(+latitude.toFixed(5)),longitude:String(+longitude.toFixed(5)),
        field:'longitude',replace:true};
    },
    back() { editor = null; },
    field(key) { editor.field = key; editor.replace = true; editor.signFirst = false; },
    key(label) {
      const field = editor.field;
      let value = editor[field];
      if (label === '退格') value = value.slice(0,-1);
      else if (label === '清空') value = '';
      else if (label === '±') value = value.startsWith('-') ? value.slice(1) : '-' + value;
      else {
        if (editor.replace) value = editor.signFirst && value.startsWith('-') ? '-' : '';
        if (label === '.' && (value === '' || value === '-')) value += '0';
        if (value.length < 10 && !(label === '.' && value.includes('.'))) value += label;
      }
      locator.cancel();
      editor[field] = value;
      editor.signFirst = label === '±' && editor.replace;
      editor.replace = editor.signFirst;
      editor.error = '';
      editor.edited = true;
    },
    locate() {
      if (locator.pending) return;
      actions.location();
      locator.locate();
    },
    apply() {
      const lat = parseFloat(editor.latitude), lon = parseFloat(editor.longitude);
      if (!validSite(lat,lon)) { editor.error = '请检查经纬度范围'; return; }
      if (editor.edited) locator.manual(lat,lon);
      actions.back();
    },
    sound() {
      if (!controls.toggleSound()) warning = '无法播放自然声';
    },
    choose(key,value) { settings[key] = value; controls.commit(); },
    slide(range,t) {
      const value = range.valueAt(t);
      if (range.key === 'time') {
        if (observation.live || value !== observation.minutes) observation.setLocal(value);
        return;
      }
      if (value !== settings[range.key]) {
        settings[range.key] = value;
        dirty = true;
      }
    },
  };
  function point(frame,source) {
    const ray = source?.targetRaySpace ? frame.getPose(source.targetRaySpace,space)?.transform.matrix : viewer;
    return ray && placement ? panelPoint(placement,ray) : null;
  }
  function targetAt(p) {
    return p && targets.find(t => p.x>=t.x && p.x<t.x+t.w && p.y>=t.y && p.y<t.y+t.h);
  }
  session.addEventListener('selectstart', e => {
    if (session.visibilityState !== 'visible') return;
    if (!open) {
      if (isLeftController(e.inputSource)) leftSelect = e.inputSource;
      return;
    }
    if (drag) return;
    const p = point(e.frame,e.inputSource);
    const target = targetAt(p);
    if (target?.slide) {
      drag = {source:e.inputSource,target};
      target.slide(p.x);
    }
  });
  session.addEventListener('select', e => {
    if (session.visibilityState !== 'visible' || drag) return;
    // A press begun on the sky belongs to zoom through release,
    // even if B opened the panel in the meantime.
    if (isLeftController(e.inputSource) && (!open || leftSelect === e.inputSource)) return;
    const selectOpens = e.inputSource?.hand || !controllerButton(session.inputSources,'right',5);
    if (!open) {
      if (selectOpens) toggle();
      else reset();
      return;
    }
    const p = point(e.frame,e.inputSource);
    const target = targetAt(p);
    if (!target) {
      // A hand user who has turned away can dismiss the panel and reopen it
      // in front of them, even if the close button is out of view.
      if (selectOpens && (!p || p.x<0 || p.x>width || p.y<0 || p.y>height)) toggle();
      return;
    }
    warning = '';
    if (target.slide) { target.slide(p.x); controls.commit(); }
    else target.click();
    dirty = true;
  });
  session.addEventListener('selectend', e => {
    if (leftSelect === e.inputSource) leftSelect = null;
    if (drag?.source === e.inputSource) finishDrag();
  });
  session.addEventListener('inputsourceschange', e => {
    if (e.removed?.includes(leftSelect)) leftSelect = null;
    finishDrag();
    dirty = true;
  });
  session.addEventListener('visibilitychange', () => { leftSelect = null; finishDrag(); });
  space.addEventListener('reset', () => { finishDrag(); placement = null; });

  function update(now,frame,pose,resolution) {
    viewer = pose.transform.matrix;
    const sources = session.inputSources || [];
    const a = controllerButton(sources,'right',4), b = controllerButton(sources,'right',5);
    const aDown = isDown(a), bDown = isDown(b);
    const visible = session.visibilityState === 'visible';
    const toggled = visible && aDown && !aPressed;
    if (toggled) {
      controls.toggleCheckbox('constellations');
      hintUntil = 0;
      dirty = true;
    }
    if (visible && bDown && !bPressed) toggle();
    aPressed = aDown;
    bPressed = bDown;
    const step = readGrips();
    if (!visible || !viewer) return false;
    if (step) {
      controls.cycleOverlay(step);
      dirty = true;
    }
    if (!open && (step || (toggled && settings.constellations && settings.overlayMode === 'planets'))) {
      modeHint = controls.overlayHint();
      timeHint = '';
      placement = placePanel(viewer,.46);
      hintUntil = now + 1600;
    }
    const timeChanged = lastLive !== observation.live || (!observation.live && observation.utc !== lastUtc);
    lastLive = observation.live;
    lastUtc = observation.utc;
    if (!open) {
      if (hintUntil == null) hintUntil = now + 4500;
      if (timeChanged) {
        modeHint = '';
        if (!timeHint || now >= hintUntil) placement = placePanel(viewer,.46);
        hintUntil = now + 1800;
        if (!timeHint || now-lastHint > 90 || observation.live) {
          timeHint = observation.label;
          lastHint = now;
          dirty = true;
        }
      } else if (timeHint && timeHint !== observation.label) {
        timeHint = observation.label;
        dirty = true;
      }
      if (now >= hintUntil) return false;
      if (!placement) placement = placePanel(viewer,.46);
      if (dirty) {
        const showZoomHint = !timeHint && !modeHint && controllerButton(sources,'left',0);
        pointers.fill(-40);
        canvas.width = 674;
        canvas.height = showZoomHint ? 144 : 86;
        box(ctx,2,2,670,canvas.height-4,41,'#0b1729e8','#7890aa');
        if (timeHint || modeHint) {
          text(ctx,timeHint || modeHint,337,44,32,accent,'center');
        } else if (a && b) {
          for (const [key,caption,x] of [['A','开关叠加',60],['B','设置',530]]) {
            box(ctx,x-29,14,58,58,29,'#263c55','#94b3ce');
            text(ctx,key,x,45,35,ink,'center');
            text(ctx,caption,x+42,44,30);
          }
          text(ctx,'左右抓握切换类别',360,44,28,muted,'center');
        } else if (b) {
          box(ctx,101,14,58,58,29,'#263c55','#94b3ce');
          text(ctx,'B',130,45,35,ink,'center');
          text(ctx,'按右手柄 B 键打开观星设置',180,44,31);
        } else {
          text(ctx,'按右扳机或捏合，打开观星设置',337,44,31,ink,'center');
        }
        if (showZoomHint) text(ctx,'按住左扳机放大  ·  上下拨动左摇杆调倍率',337,106,28,accent,'center');
        surface.update(canvas);
        dirty = false;
      }
      return true;
    }
    if (!placement) placement = placePanel(viewer);
    pointers.fill(-40);
    const next = [];
    let offset = 0;
    for (const source of sources) {
      const p = point(frame,source);
      if (!p) continue;
      if (drag?.source === source) drag.target.slide(p.x);
      const target = drag?.source === source ? drag.target : targetAt(p);
      if (target) next.push(target.id);
      if (offset < 4) {
        pointers[offset++] = p.x;
        pointers[offset++] = p.y;
      }
    }
    if (lastSite !== observation.site || lastLabel !== observation.label || lastMessage !== locator.message) {
      if (editor && !editor.edited && lastSite !== observation.site) actions.location();
      lastSite = observation.site;
      lastLabel = observation.label;
      lastMessage = locator.message;
      dirty = true;
    }
    if (dirty || detail !== resolution || next.join() !== hover.join()) {
      if (canvas.width !== width) { canvas.width = width; canvas.height = height; }
      hover = next;
      detail = resolution;
      targets = paint(ctx,settings,controls,actions,hover,warning || (detail && '单眼 ' + detail),editor);
      surface.update(canvas);
      dirty = false;
    }
    return true;
  }
  return {
    get open() { return open; },
    get leftSelect() { return leftSelect; },
    update,
    qualityFailed() { warning = '已使用 ' + settings.quality.toUpperCase(); controls.commit(); dirty = true; },
    draw(view) { surface.draw(view,placement,pixelsPerMeter,pointers); },
    dispose() { surface.dispose(); },
  };
}
