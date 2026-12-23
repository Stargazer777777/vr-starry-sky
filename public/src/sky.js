import {Body, Equator, Illumination, KM_PER_AU, MakeTime, Observer, Rotation_EQJ_HOR, RotationAxis} from '../vendor/astronomy.js';

// Column-major rotations. Local +X is west, +Y is up, -Z is south.
export const DEG = Math.PI / 180;
export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
// Eye level above the meadow in metres, relative to the initial head position.
export const eyeHeight = 0.85;
export const heightForPosture = posture => posture === 'lying' ? .235 : eyeHeight;

export const planetNames = {
  Mercury:'水星', Venus:'金星', Mars:'火星', Jupiter:'木星',
  Saturn:'土星', Uranus:'天王星', Neptune:'海王星',
};

// Equatorial radii (km) from https://ssd.jpl.nasa.gov/planets/phys_par.html
// followed by display tints. Apparent brightness comes from Illumination.
const planetAppearance = {
  Mercury:[2440.53, [.94,.88,.81]], Venus:[6051.8, [1,.96,.82]],
  Mars:[3396.19, [1,.53,.32]], Jupiter:[71492, [1,.88,.73]],
  Saturn:[60268, [1,.84,.58]], Uranus:[25559, [.57,.92,1]],
  Neptune:[24764, [.43,.67,1]],
};

export function multiply(a, b) {
  const result = new Float32Array(9);
  for (let col = 0; col < 9; col += 3) {
    for (let row = 0; row < 3; row++) {
      result[col + row] = a[row]*b[col] + a[row+3]*b[col+1] + a[row+6]*b[col+2];
    }
  }
  return result;
}

export function rotate(m, x, y, z) {
  return [m[0]*x + m[3]*y + m[6]*z, m[1]*x + m[4]*y + m[7]*z, m[2]*x + m[5]*y + m[8]*z];
}

// Transpose of the ICRS to galactic rotation.
export const galacticToEquatorial = [
  -.0548755604, -.8734370902, -.4838350155,
   .4941094279, -.4448296300, .7469822445,
  -.8676661490, -.1980763734, .4559837762,
];

function horizonMatrix(time, observer) {
  // EQJ is the J2000 frame of the catalogue. HOR uses north, west, zenith.
  const columns = Rotation_EQJ_HOR(time, observer).rot;
  return new Float32Array(columns.flatMap(([north,west,up]) => [west,up,north]));
}

export function equatorialToWorld(utc, latitude, longitude) {
  return horizonMatrix(new Date(utc), new Observer(latitude, longitude, 0));
}

function bodyPosition(body, time, observer, matrix, radiusKm = 0) {
  // Topocentric vectors retain lunar parallax even close to the horizon.
  const {vec,dist} = Equator(body, time, observer, false, true);
  const p = rotate(matrix,vec.x,vec.y,vec.z);
  const length = Math.hypot(...p);
  const direction = p.map(x => x/length);
  const altitude = Math.asin(direction[1])/DEG;
  const azimuth = (360 + Math.atan2(-direction[0],direction[2])/DEG)%360;
  const radius = Math.asin(radiusKm/(dist*KM_PER_AU));
  const anchor = [vec.x/dist,vec.y/dist,vec.z/dist];
  return {id:body, anchor, direction, altitude, azimuth, radius, dist, up:altitude > 0};
}

function planetPosition(id, time, observer, stars) {
  const [radius,tint] = planetAppearance[id];
  const planet = bodyPosition(Body[id],time,observer,stars,radius);
  const {mag,hc} = Illumination(Body[id],time);
  const {x,y,z} = RotationAxis(Body[id],time).north;
  planet.pole = rotate(stars,x,y,z);
  planet.light = rotate(stars,-hc.x,-hc.y,-hc.z);
  planet.mag = mag;
  planet.tint = tint;
  return planet;
}

// Body-fixed axes of the lunar map. Rotate the ascending node in the lunar
// equator by the prime meridian angle, then move all three axes into the sky.
function lunarFrame(time, matrix) {
  const axis = RotationAxis(Body.Moon,time);
  const a = axis.ra*15*DEG, w = axis.spin*DEG;
  const {x,y,z} = axis.north;
  const node = [-Math.sin(a), Math.cos(a), 0];
  const east = [-z*Math.cos(a), -z*Math.sin(a), Math.hypot(x,y)];
  return multiply(matrix, [
    ...node.map((v,i) => v*Math.cos(w) + east[i]*Math.sin(w)),
    ...node.map((v,i) => east[i]*Math.cos(w) - v*Math.sin(w)),
    x,y,z,
  ]);
}

function smooth(a,b,x) {
  const t = clamp((x-a)/(b-a),0,1);
  return t*t*(3-2*t);
}

// One immutable snapshot per observation, shared by the preview, HUD and both eyes.
export function skyAt(utc, latitude, longitude) {
  const time = MakeTime(new Date(utc));
  const observer = new Observer(latitude, longitude, 0);
  const stars = horizonMatrix(time,observer);
  const sun = bodyPosition(Body.Sun,time,observer,stars,695700);
  const moon = bodyPosition(Body.Moon,time,observer,stars,1737.4);
  const light = sun.direction.map((v,i) => v*sun.dist - moon.direction[i]*moon.dist);
  const length = Math.hypot(...light);
  moon.light = light.map(v => v/length);
  moon.illumination = clamp((1 - moon.light.reduce((sum,v,i) => sum + v*moon.direction[i],0))/2,0,1);
  moon.frame = lunarFrame(time,stars);
  const daylight = smooth(-10,9,sun.altitude);
  const moonlight = smooth(0,25,moon.altitude)*moon.illumination**2*(1-daylight);
  const darkness = 1-smooth(-15,-1,sun.altitude);
  let planets;
  return {
    stars, dust:multiply(stars,galacticToEquatorial), sun, moon, daylight, darkness, moonlight,
    // One ephemeris per snapshot for the sky, both eyes and optional labels.
    get planets() {
      return planets ??= Object.keys(planetNames).map(id => planetPosition(id,time,observer,stars));
    },
  };
}

export function viewRotation(yaw, pitch) {
  const s = Math.sin(yaw), c = Math.cos(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch);
  return new Float32Array([c, -s*sp, -s*cp, 0, cp, -sp, s, c*sp, c*cp]);
}

export function perspective(fov, aspect) {
  const f = 1 / Math.tan(fov/2), near = .035, far = 150;
  return new Float32Array([
    f/aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (near+far)/(near-far), -1,
    0, 0, 2*far*near/(near-far), 0,
  ]);
}

export function makeDome() {
  const vertices = [], indices = [];
  const width = 256, height = 128;
  for (let j = 0; j <= height; j++) {
    const b = Math.PI * (.5 - j / height);
    for (let i = 0; i <= width; i++) {
      const l = Math.PI * (1 - 2 * i / width);
      vertices.push(Math.cos(l)*Math.cos(b), Math.sin(l)*Math.cos(b), Math.sin(b),
        i / width, .5 - b / (135 * DEG));
      if (j && i) {
        const p = j*(width+1) + i;
        indices.push(p-width-2, p-width-1, p, p-width-2, p, p-1);
      }
    }
  }
  return {vertices: new Float32Array(vertices), indices: new Uint16Array(indices)};
}

// Display-referred colour ramp keyed by Johnson B−V. A blue-white Vega,
// warm Arcturus and amber-red Antares stay distinguishable even in tiny PSFs.
const ramp = [
  [-.4, .42, .62, 1], [-.15, .54, .72, 1], [0, .68, .82, 1],
  [.3, .85, .92, 1], [.55, 1, .97, .9], [.82, 1, .86, .66],
  [1.2, 1, .72, .43], [1.65, 1, .55, .30], [2.1, 1, .36, .21],
];
export function starColor(bv) {
  const x = clamp(bv, -.4, 2.1);
  let i = 1;
  while (ramp[i][0] < x) i++;
  const a = ramp[i-1], b = ramp[i], t = (x-a[0]) / (b[0]-a[0]);
  return [1,2,3].map(k => a[k] + t*(b[k]-a[k]));
}

export function readCatalog(buffer) {
  if (buffer.byteLength !== 83479 * 10) throw Error('星表数据不完整，请刷新页面');
  const packed = new Int16Array(buffer);
  const vertices = new Float32Array(packed.length / 5 * 8);
  let brightCount = 0;
  for (let i = 0, j = 0; i < packed.length; i += 5, j += 8) {
    const mag = packed[i+3] * .001;
    if (mag <= 7.5) brightCount++;
    vertices[j] = packed[i] / 32767;
    vertices[j+1] = packed[i+1] / 32767;
    vertices[j+2] = packed[i+2] / 32767;
    vertices[j+3] = mag;
    vertices.set(starColor(packed[i+4] * .001), j+4);
    vertices[j+7] = ((Math.imul(i+1, 2654435761) >>> 0) / 4294967296);
  }
  return {vertices, brightCount};
}
