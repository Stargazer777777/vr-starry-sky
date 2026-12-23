import {nebulae, clusters} from '../data/deep-sky.js';
import {DEG, starColor} from './sky.js';

// The catalogue anchors are also used by overlays.js. Keep every offset in
// J2000 so neither head motion nor a change of date rearranges a cluster.
export function makeDeepSky() {
  const patches = [], members = [];
  function patch(object, kind) {
    // Only the Coalsack lacks a diameter. Use a broad 5° dust field.
    const {anchor,major=300,minor=major,pa=90,mag,blueMag} = object;
    const radius = Math.tan(major*DEG/120);
    patches.push(...anchor,radius,Math.tan(minor*DEG/120),pa*DEG,mag ?? blueMag ?? 6.5,kind);
    return radius;
  }
  nebulae.forEach(patch); // nonnegative kind is the index in nebulae.webp
  for (const object of clusters) {
    const {anchor:[x,y,z],globular,id} = object;
    const radius = patch(object,globular ? -2 : -1);
    const cosDec = Math.hypot(x,y);
    const ca = x/cosDec, sa = y/cosDec;
    let seed = 1;
    for (const c of id) seed = Math.imul(seed,31) + c.charCodeAt(0);
    const random = () => (seed = (Math.imul(seed,1664525) + 1013904223) >>> 0) / 4294967296;
    // HYG already supplies the bright stars. Simulate the unresolved population
    // with a truncated projected Plummer profile and a wider core for open groups.
    const core = globular ? .17 : .62;
    const count = globular ? 480 : 96;
    for (let i=0; i<count; i++) {
      const t = random()/(1+core*core);
      const r = radius*core*Math.sqrt(t/(1-t));
      const a = random()*Math.PI*2, east = r*Math.cos(a), north = r*Math.sin(a);
      const k = 1/Math.hypot(1,r);
      const color = starColor((globular ? .33 : -.18) + random()**2*1.18);
      // Magnitudes here weight the simulated grain, not individual measurements.
      members.push(k*(x-east*sa-north*ca*z), k*(y+east*ca-north*sa*z),
        k*(z+north*cosDec), 7.25+1.65*random(), ...color, radius*(globular ? .43 : 1));
    }
  }
  return {patches:new Float32Array(patches), members:new Float32Array(members)};
}

export const planetLayout = [3,3,3,3,3];

export function writePlanets(vertices, planets) {
  let count = 0;
  for (const p of planets) {
    if (!p.up) continue;
    const i = count++ * 15;
    vertices.set(p.direction,i);
    vertices.set(p.pole,i+3);
    vertices.set(p.light,i+6);
    vertices.set(p.tint,i+9);
    vertices[i+12] = Math.tan(p.radius);
    vertices[i+13] = p.mag;
    vertices[i+14] = p.id === 'Jupiter' ? 1 : p.id === 'Saturn' ? 2 : 0;
  }
  return count;
}
