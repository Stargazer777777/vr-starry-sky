// Fixed, repeatable geometry. All distances in metres. The distant relief is
// built in angular coordinates so the same ridgeline closes around the viewer.
const TAU = Math.PI * 2;
const meadowRadius = 24, nearRadius = 7;
const groundSlope = .003;
function randomGenerator(seed) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

class Mesh {
  vertices = [];
  indices = [];
  point(x, y, z, rgb, light = 1, bend = 0) {
    const i = this.vertices.length / 7;
    this.vertices.push(x, y, z, rgb[0]*light/255, rgb[1]*light/255, rgb[2]*light/255, bend);
    return i;
  }
  pair(x, y, z, dx, dz, rgb, light, bend, connect = true) {
    const i = this.point(x-dx, y, z-dz, rgb, light, bend);
    if (connect && dx === 0 && dz === 0) {
      this.indices.push(i-2, i-1, i);
      return;
    }
    this.point(x+dx, y, z+dz, rgb, light, bend);
    if (connect) this.indices.push(i-2, i-1, i, i-1, i, i+1);
  }
  finish() {
    return {vertices: new Float32Array(this.vertices), indices: new Uint32Array(this.indices)};
  }
}

export function makeHorizon() {
  const vertices = [], indices = [];
  const n = 256;
  for (let i=0; i<=n; i++) {
    const a = (i/n - .5)*TAU, x = Math.sin(a), z = -Math.cos(a);
    vertices.push(x,384*TAU/8192,z,i/n,0, x,-128*TAU/8192,z,i/n,1);
    const p = 2*i;
    if (i) indices.push(p-2,p-1,p,p-1,p,p+1);
  }
  return {vertices: new Float32Array(vertices), indices: new Uint16Array(indices)};
}

export function makeGround() {
  const random = randomGenerator(709431);
  const mesh = new Mesh();
  // A continuous floor with softly varied patches of starlight.
  const ground = [5, 11, 15], treeLine = [4, 11, 17];
  const n = meadowRadius * 2;
  for (let row = 0; row <= n; row++) {
    for (let col = 0; col <= n; col++) {
      const x = col - meadowRadius, z = row - meadowRadius;
      const r = Math.hypot(x, z);
      const y = r < 2 ? 0 : .024*Math.sin(x*2+z) + groundSlope*r;
      // Dark soil under the blades blends into the distant tree line.
      const light = .34 + .39*random() + .35*Math.min(1, r/12);
      const fade = Math.min(1, Math.max(0, (r-14)/(meadowRadius-14)));
      const color = ground.map((v,k) => v*light*(1-fade) + treeLine[k]*fade);
      const i = mesh.point(x, y, z, color);
      if (row && col) mesh.indices.push(i-n-2, i-n-1, i, i-n-2, i-1, i);
    }
  }
  return mesh.finish();
}

// Small groups scattered through the grass. Each insect has a home in
// metres, an independent flight phase, flash phase, speed and colour.
export function makeFireflies() {
  const random = randomGenerator(85147);
  const vertices = [];
  const patches = 60;
  for (let i=0; i<patches; i++) {
    const angle = (i + random())*TAU/patches;
    const radius = 1.35 + 4.85*random();
    const count = 1 + Math.floor(4*random());
    for (let j=0; j<count; j++) {
      const a = angle + (random()-.5)*.9/radius;
      const r = radius + (random()-.5)*.9;
      // Keep nearby flashes low enough to leave the overhead view clear.
      const y = .22 + Math.min(.45, .14*r)*random()**1.45;
      vertices.push(Math.sin(a)*r, y, -Math.cos(a)*r,
        TAU*random(), TAU*random(), random(), random());
    }
  }
  return {vertices:new Float32Array(vertices), quads:true};
}

export function makeMeadow() {
  const random = randomGenerator(347156);
  const mesh = new Mesh();
  const sectors = 24;
  const groups = Array.from({length:sectors*4+1}, () => ({
    min:[Infinity,Infinity,Infinity], max:[-Infinity,-Infinity,-Infinity], indices:[],
  }));
  // A shallow depression keeps nearby foliage out of the overhead view.
  // As distance increases, use fewer segments and broader blades.
  function addCluster(a, r) {
    const band = r < .85 ? 0 : r < 2.1 ? 1 : r < nearRadius ? 2 : 3;
    const group = groups[Math.floor(a/TAU*sectors) + sectors*band];
    mesh.indices = group.indices;
    const start = mesh.vertices.length;
    const cx = Math.sin(a)*r, cz = -Math.cos(a)*r;
    const patch = .5 + .27*Math.sin(cx*4+cz*2.1) + .22*Math.cos(cz*5-cx);
    const length = (.085 + .116*random()+.095*patch) * Math.min(1, .32 + (r-.26)*1.6);
    // From seated height the next few metres of grass fill the foreground.
    const tall = Math.min(1, Math.max(0, (r-1.7)/2));
    const count = r < 1.5 ? 7 : r < nearRadius ? 5 : 4;
    const beyond = Math.max(0, r-nearRadius);
    const root = -.012 + groundSlope*beyond;
    const spread = .077 + .013*beyond;
    const widthScale = 1 + Math.min(r,nearRadius)*.60 + beyond*.23;
    // Soften dark roots into the cool, distant ground under the tree line.
    const ambient = .43*beyond/r;
    const tint = random();
    const rgb = [8+12*tint, 21+11*tint, 24+5*tint + 18*ambient];
    const light = (.39+1.01*random()) * (.77+patch*.45) / (1 + Math.min(r,12)*.14) * (1 + .55*tall);
    for (let k=0; k<count; k++) {
      const x = cx + (random()-.5)*spread, z = cz + (random()-.5)*spread;
      const seed = k === 0 && r > .70 && r < 3.8 && random() < .23;
      const height = length * (seed ? 1.18 + random()*.74 : (.46+random()*.69)*(1 + .7*tall));
      const angle = a + (random()-.5)*2.66;
      const w = (seed ? .00068 : .0012+random()*.0032) * widthScale;
      const dx = w*Math.cos(angle), dz = w*Math.sin(angle);
      const lean = random()*TAU;
      const curve = height * (seed ? .31 : .15+random()*.78);
      const bendX = Math.sin(lean)*curve + height*.13, bendZ = Math.cos(lean)*curve;
      const steps = seed ? 5 : r < .94 ? 3 : r < 2.2 ? 2 : 1;
      const luminance = light * (.45+.8*random());
      const sway = height*(.022+.065*random());
      for (let j = 0; j <= steps; j++) {
        const t = j/steps, q = t*t, taper = seed ? 1-t*.41 : 1-q;
        mesh.pair(x+bendX*q, root+height*(t-q*.12), z+bendZ*q, dx*taper, dz*taper,
          rgb, ambient + luminance*(.18+.88*t+.15*q), sway*q, j > 0);
      }
      if (!seed) continue;
      const sheaf = random() > .5 ? [60, 69, 68] : [62, 63, 52];
      for (let j=0; j<=14; j++) {
        const f = j/14, q = 1 + .36*f, size = Math.sin(f*Math.PI) * (j%2 ? 2.5 : 1.3);
        mesh.pair(x+bendX*q, root+height*(.88+f*.13), z+bendZ*q, dx*size, dz*size,
          sheaf, luminance*(.67+.4*random()), sway*q, j>0);
      }
    }
    for (let i=start; i<mesh.vertices.length; i+=7) {
      for (let j=0; j<3; j++) {
        const v = mesh.vertices[i+j], pad = j===1 ? 0 : mesh.vertices[i+6];
        group.min[j] = Math.min(group.min[j], v-pad);
        group.max[j] = Math.max(group.max[j], v+pad);
      }
    }
  }
  for (let i=0; i<5050; i++) addCluster(random()*TAU, .29 + 6.7*random()**1.65);
  // Short, flattened grass under the observer. Its separate low bounding box
  // culls the entire patch together while looking up.
  const centre = groups.at(-1);
  centre.min = [-.56, -.015, -.56];
  centre.max = [.56, .082, .56];
  mesh.indices = centre.indices;
  for (let i=0; i<4200; i++) {
    const a = random()*TAU, r = Math.sqrt(random())*.385;
    const x = Math.cos(a)*r, z = Math.sin(a)*r;
    const length = .031 + .083*random();
    const tilt = .15 + .75*random() + .85*Math.sin(z*11) + .64*Math.sin(x*17);
    const distance = length*(.78+.2*random());
    const dx = Math.sin(tilt)*distance, dz = Math.cos(tilt)*distance;
    const width = .001+.0028*random(), w = width*Math.cos(tilt), d = -width*Math.sin(tilt);
    const h = length * (.14+random()*.16+r*.62);
    const light = .18 + .75*random();
    const rgb = [9+10*random(), 19+10*random(), 18+10*random()];
    mesh.pair(x,-.004,z,w,d,rgb,.2*light,0,false);
    mesh.pair(x+dx*.38,h*.9,z+dz*.38,w*.7,d*.7,rgb,.81*light,0);
    mesh.pair(x+dx,h,z+dz,0,0,rgb,1.21*light,0);
  }
  // Keep the foreground intact. A logarithmic radius spreads single-triangle
  // blades through the distance with fewer tufts per square metre farther out.
  const farClusters = 4200;
  for (let i=0; i<farClusters; i++) {
    const a = (i + random())*TAU/farClusters;
    addCluster(a, nearRadius*(meadowRadius/nearRadius)**random());
  }
  mesh.indices = [];
  for (const g of groups) {
    g.first = mesh.indices.length;
    g.count = g.indices.length;
    mesh.indices.push(...g.indices);
    delete g.indices;
  }
  return {...mesh.finish(), groups};
}

// Normals of the four inward frustum planes in world coordinates. Works
// with asymmetric per-eye projections and head roll.
export function visibleRanges(groups, view, projection, eye) {
  const planes = [];
  for (const axis of [0,1]) {
    for (const sign of [1,-1]) {
      // Clip W ± X or Y, including rotation of a canted display during zoom.
      const x = projection[3] + sign * projection[axis];
      const y = projection[7] + sign * projection[4+axis];
      const z = projection[11] + sign * projection[8+axis];
      planes.push([0,3,6].map(i => x*view[i]+y*view[i+1]+z*view[i+2]));
    }
  }
  const ranges = [];
  for (const g of groups) {
    if (!g.count) continue;
    let visible = true;
    for (const p of planes) {
      let d = 0;
      for (let i=0; i<3; i++) d += p[i]*((p[i] > 0 ? g.max : g.min)[i]-eye[i]);
      if (d < 0) { visible = false; break; }
    }
    if (visible) {
      const last = ranges.at(-1);
      if (last && last.first + last.count === g.first) last.count += g.count;
      else ranges.push({first:g.first, count:g.count});
    }
  }
  return ranges;
}
