import {constellations} from '../data/constellations.js';
import {clusters, nebulae} from '../data/deep-sky.js';
import {planetNames, rotate} from './sky.js';

export const fontSize = 40;
const font = fontSize + 'px Arial,StarText,"Microsoft YaHei",sans-serif';
const colors = {constellations:'#c1e4ff', nebulae:'#efccff', clusters:'#a5f3e1', planets:'#ffda91'};
const planets = Object.entries(planetNames).map(([id,name]) => ({id,name}));
const groups = {constellations, nebulae, clusters, planets};

function targets(mode, sky) {
  return mode === 'planets' ? sky.planets : groups[mode];
}

function project(anchor, sky, view, focal) {
  const direction = rotate(sky.stars,...anchor);
  if (direction[1] <= .04) return;
  const [a,b,z] = rotate(view,...direction);
  if (z >= 0) return;
  return {x:-a*focal/z,y:b*focal/z,scale:-focal/z};
}

// The preview pointer and focal length are in CSS pixels relative to centre.
// In crowded fields only the nearest reticle should respond.
export function pickMarker(mode, sky, view, focal, x, y) {
  if (mode === 'constellations') return;
  let best = 15, result;
  for (const object of targets(mode,sky)) {
    const p = project(object.anchor,sky,view,focal);
    if (!p) continue;
    const distance = Math.hypot(x-p.x,y-p.y);
    if (distance < best) {
      result = object;
      best = distance;
    }
  }
  return result;
}

// All reticles are hollow. The sky pass supplies the light at their centres.
function symbol(ctx, mode, x, y) {
  ctx.save();
  ctx.beginPath();
  if (mode === 'clusters') ctx.setLineDash([5,4]);
  if (mode === 'nebulae') {
    for (let i=0; i<4; i++) {
      const a = i*Math.PI/2;
      ctx.moveTo(x+18*Math.cos(a+.18),y+18*Math.sin(a+.18));
      ctx.arc(x,y,18,a+.18,a+Math.PI/2-.18);
    }
  } else {
    ctx.arc(x,y,mode === 'planets' ? 16 : 17,0,2*Math.PI);
    if (mode === 'globular') {
      ctx.moveTo(x-17,y); ctx.lineTo(x+17,y);
      ctx.moveTo(x,y-17); ctx.lineTo(x,y+17);
    }
  }
  ctx.lineWidth = 6;
  ctx.stroke();
  ctx.strokeStyle = ctx.fillStyle;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.restore();
}

// Pack the labels once, in atlas pixels. Both eyes reuse the same text,
// marker shapes and offsets even with asymmetric headset projections.
export function makeOverlayAtlas() {
  const atlas = document.createElement('canvas');
  atlas.width = 2048;
  const ctx = atlas.getContext('2d');
  ctx.font = font;
  ctx.letterSpacing = '2px';
  const cells = new Map();
  let x = 0, y = 0;
  function add(id,mode,text) {
    const width = text ? Math.ceil((ctx.measureText(text).width+24)/8)*8 : 64;
    if (x+width > atlas.width) { x = 0; y += 64; }
    cells.set(id,{mode,text,rect:[x,y,width,64]});
    x += width;
  }
  for (const [mode,objects] of Object.entries(groups)) {
    if (mode !== 'constellations') add(mode,mode);
    for (const {id,name} of objects) {
      const deepSky = mode === 'nebulae' || mode === 'clusters';
      add(id,mode,deepSky ? (name ? id+' '+name : id) : name);
    }
  }
  add('globular','globular');
  atlas.height = y+64;
  ctx.font = font;
  ctx.letterSpacing = '2px';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#041025df';
  ctx.shadowColor = '#01091d';
  ctx.shadowBlur = 6;
  for (const {mode,text,rect:[x,y,w,h]} of cells.values()) {
    ctx.fillStyle = colors[mode] ?? colors.clusters;
    if (!text) symbol(ctx,mode,x+w/2,y+h/2);
    else {
      ctx.strokeText(text,x+w/2,y+h/2);
      ctx.fillText(text,x+w/2,y+h/2);
    }
  }
  return {atlas,cells};
}

// Each instance contains a J2000 direction, an atlas rectangle and a label
// offset. Reserve all visible marker positions before placing any captions.
export const markerCapacity = 2*Math.max(nebulae.length,clusters.length,planets.length);
export function layoutMarkers(vertices,cells,mode,sky,view,focal) {
  const objects = targets(mode,sky);
  const occupied = [], visible = [];
  let count = 0;
  function put(anchor,rect,dx,dy) {
    const i = count++ * 9;
    vertices.set(anchor,i);
    vertices.set(rect,i+3);
    vertices[i+7] = dx;
    vertices[i+8] = dy;
  }
  for (const {anchor,id,globular,radius} of objects) {
    const p = project(anchor,sky,view,focal);
    if (!p) continue;
    const {x,y,scale} = p;
    const disc = radius ? radius*scale*(id === 'Saturn' ? 2.3 : 1) : 0;
    if (disc < 12) put(anchor,cells.get(globular ? 'globular' : mode).rect,0,0);
    const gap = Math.max(26,disc+6);
    occupied.push({x,y,half:gap-5});
    visible.push({x,y,anchor,gap,rect:cells.get(id).rect});
  }
  for (const {x,y,anchor,gap,rect} of visible) {
    const half = rect[2]/2;
    for (const [dx,dy] of [[0,gap+26],[0,-gap-26],[half+gap,0],[-half-gap,0]]) {
      const cx = x+dx, cy = y+dy;
      if (occupied.some(p => Math.abs(cx-p.x) < half+p.half && Math.abs(cy-p.y) < 48)) continue;
      put(anchor,rect,dx,dy);
      occupied.push({x:cx,y:cy,half});
      break;
    }
  }
  return count;
}
