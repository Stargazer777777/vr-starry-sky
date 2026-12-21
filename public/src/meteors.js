import {clamp, DEG, rotate} from './sky.js';

// A simulated summer shower. Projecting one incoming direction onto the
// tangent plane at each meteor makes its path trace back to the radiant.
const radiant = [.405, -.652, .641];
const colors = [
  [.62,.80,1], [.82,.92,1], [.93,1,.97], [.57,1,.84], [1,.83,.60],
];
const embers = [[1,.55,.22], [1,.76,.38]];
const fireColors = [...embers, [.39,1,.80], [.55,.83,1]];

function direction(az,alt) {
  const c = Math.cos(alt);
  return [Math.sin(az)*c, Math.sin(alt), -Math.cos(az)*c];
}

export function createMeteorShower(random = Math.random) {
  const between = (a,b) => a + (b-a)*random();
  const pick = values => values[Math.floor(random()*values.length)];
  const trails = [];
  let last, next, fireAt, firstFire;

  function meteor(born, center, source, size, kind) {
    const dot = center[0]*source[0] + center[1]*source[1] + center[2]*source[2];
    const tangent = center.map((v,i) => v*dot - source[i]);
    const separation = Math.hypot(...tangent);
    if (separation < .001) return;

    // Short, faint needles are common. Larger bodies travel farther and
    // leave longer-lived light. Foreshorten tracks close to the radiant.
    const fire = kind === 'fireball', graze = kind === 'grazer';
    const duration = fire ? between(1.15,1.95) : graze ? between(1.6,2.5) :
      between(.20,.40) + .91*size*size;
    const arc = fire ? between(26,46) : graze ? between(33,57) : between(4,9) + size*between(13,29);
    const length = 2*Math.tan(.5*arc*DEG*(.28+.72*separation));
    const delta = tangent.map(v => v*length/separation);
    const start = center.map((v,i) => v - .5*delta[i]);
    const tint = pick(fire ? fireColors : colors);
    const radius = fire ? between(1.15,1.68) : between(.30,.42) + .54*size;
    const power = fire ? between(1.6,2.3) : between(.26,.54) + .97*size;
    const trail = fire ? between(.14,.22) : between(.055,.12) + .052*size;
    const flare = fire ? between(.54,.76) : 0;
    trails.push({born,duration,start,delta,tint,radius,power,trail,flare,kind});

    // Smaller burning pieces peel away from the exact point of the flare.
    if (!fire || random() < .18) return;
    const split = start.map((v,i) => v + flare*delta[i]);
    const normal = center.map((_,i) => {
      const j = (i+1)%3, k = (i+2)%3;
      return (center[j]*delta[k] - center[k]*delta[j])/length;
    });
    const count = Math.floor(between(3,8));
    for (let i=0; i<count; i++) {
      const life = duration*between(.13,.36);
      const speed = life/duration*between(.36,.85);
      const spread = (i%2 ? -1 : 1) * between(.009,.029);
      const drift = delta.map((v,j) => v*speed + normal[j]*spread);
      trails.push({kind:'fragment', born:born + flare*duration, duration:life, start:split, delta:drift,
        tint:pick(embers), radius:between(.42,.72), power:between(.65,1.30),
        trail:between(.08,.19), flare:0});
    }
  }

  // Only the opening streak and first fireball start near the viewer's
  // direction. Once born, no track depends on head or camera movement.
  function nearView(view) {
    const az = Math.atan2(-view[2],view[8]) + between(-14,14)*DEG;
    const alt = clamp(Math.asin(clamp(-view[5],-1,1)),20*DEG,75*DEG) + between(2,10)*DEG;
    return direction(az,alt);
  }
  function anywhere() {
    return direction(between(0,2*Math.PI), Math.asin(between(.25,1)));
  }
  function group(born, sky) {
    const az = between(0,2*Math.PI);
    if (random() < .045) {
      // A low incoming angle produces an occasional long, shallow crossing.
      const source = direction(az + pick([-1,1])*Math.PI/2, between(2,14)*DEG);
      meteor(born,direction(az,between(15,36)*DEG),source,between(.42,.88),'grazer');
      return 1;
    }
    const alt = Math.asin(between(.25,1));
    const source = random() < .78 ? rotate(sky,...radiant)
                                  : direction(between(0,2*Math.PI),between(26,82)*DEG);
    meteor(born,direction(az,alt),source,random()**1.35,'streak');
    const count = random() < .20 ? Math.floor(between(2,5)) : 1;
    for (let i=1; i<count; i++) {
      const center = direction(az+between(-23,23)*DEG, alt+between(-9,15)*DEG);
      meteor(born+i*between(.08,.24),center,source,random()**1.35,'streak');
    }
    return count;
  }

  return function update(seconds, view, sky) {
    // Both eyes get the same events. Do not replay missed bursts on resume.
    if (last == null || seconds < last || seconds-last > 5) {
      trails.length = 0;
      meteor(seconds,nearView(view),rotate(sky,...radiant),between(.70,.92),'streak');
      next = seconds + between(.18,.46);
      fireAt = seconds + between(3,6);
      firstFire = true;
    }
    last = seconds;
    // Process births in time order even if a frame spans multiple events.
    while (Math.min(next,fireAt) <= seconds) {
      if (fireAt < next) {
        meteor(fireAt,firstFire ? nearView(view) : anywhere(),rotate(sky,...radiant),1,'fireball');
        firstFire = false;
        fireAt += between(4,9);
      } else {
        next += .08*group(next,sky) + .42*random()**2;
      }
    }
    for (let i=trails.length-1; i>=0; i--) {
      const m = trails[i];
      m.phase = (seconds-m.born)/m.duration;
      if (m.phase > (m.flare ? 2.6 : 1.65)) trails.splice(i,1);
    }
    return trails;
  };
}
