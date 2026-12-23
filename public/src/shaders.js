// The panel stays in the headset's reference space, independent of eye height.
export const xrPanel = [`#version 300 es
precision highp float;
uniform mat4 projection, view, panel;
uniform vec2 size;
out vec2 uv;
void main() {
  uv = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 xy = (uv - .5) * vec2(size.x, -size.y);
  gl_Position = projection * view * panel * vec4(xy, 0., 1.);
}`, `#version 300 es
precision highp float;
uniform sampler2D image;
uniform vec4 pointers;
in vec2 uv;
out vec4 color;
void main() {
  color = texture(image, uv);
  // Draw both reticles on the GPU so pointing doesn't re-upload the canvas.
  vec2 px = uv * vec2(textureSize(image, 0));
  float d = min(distance(px, pointers.xy), distance(px, pointers.zw));
  float ring = 1. - smoothstep(1.2, 2.8, abs(d - 9.));
  float dotAlpha = 1. - smoothstep(2., 3.5, d);
  color = mix(color, vec4(.01,.045,.1,1.), .82*(1.-smoothstep(12.,14.,d)));
  color = mix(color, vec4(.94,.99,1.,1.), ring + dotAlpha);
}`];

// Calculations shared across the two eyes stay in angular coordinates. The
// projection only enters at the last step (and for the star's pixel footprint).
const vertex = `#version 300 es
precision highp float;
layout(location = 0) in vec3 position;
uniform mat4 projection;
uniform mat3 view;
uniform mat3 sky;
`;

const fragment = `#version 300 es
precision highp float;
out vec4 color;
`;

export const dome = [vertex + `
layout(location = 1) in vec2 mapUV;
out vec2 uv;
out vec2 fluxUV;
out vec3 direction;
void main(){
  uv = mapUV;
  // The mesh has an exact row at ±16.875°. The middle third on each
  // side uses the full 16k angular scale, the two outer strips are binned.
  float latitude = (mapUV.y - .5) * 8.;
  float distanceFromPlane = abs(latitude);
  float offset = min(distanceFromPlane, 1.)/3. + max(distanceFromPlane-1., 0.)/18.;
  fluxUV = vec2(mapUV.x, .5 + sign(latitude)*offset);
  direction = sky * position;
  gl_Position = projection * vec4(view * direction, 1.);
}`, fragment + `
in vec2 uv;
in vec2 fluxUV;
in vec3 direction;
uniform highp sampler2D galaxy;
uniform highp sampler2D lightMap;
uniform bool hasLight;
uniform float denoise;
uniform float exposure;
uniform float milkyWay;
uniform vec3 sun, moon;
uniform float daylight, darkness, moonlight;
uniform vec2 viewportOrigin;
void main(){
  vec3 dir = normalize(direction);
  float alt = max(dir.y, 0.);
  float low = exp2(-alt*5.2);
  float rim = exp2(-alt*15.);
  float south = .5-.5*dir.z;
  vec3 night = vec3(.010, .021, .058);
  night += vec3(.025, .048, .093) * (1.-alt);
  night += vec3(.037, .116, .166) * low;
  night += mix(vec3(.142,.135,.122), vec3(.46,.235,.128), south*south) * rim;
  // Luminance carries the shape of the dust lanes. Recover only the broad
  // colour trend from the older RGB map, rejecting sparse point noise.
  vec3 dust = vec3(0.);
  if (darkness > 0. && denoise < 1.) dust = texture(galaxy, uv).rgb;
  if (darkness > 0. && denoise > 0.) {
    vec3 smoothRGB = textureLod(galaxy, uv, 2.75).rgb;
    vec3 diffuse = smoothRGB;
    if (hasLight) {
      float red = smoothRGB.r, blue = smoothRGB.b;
      float warmth = clamp((2.34*red-1.28*blue)/(.52*red+1.40*blue+.006), -.16, 1.24);
      vec3 tint = vec3(.64, .86, 1.17) + warmth*vec3(.70,.18,-.26);
      diffuse = texture(lightMap, fluxUV).r * tint;
    }
    dust = mix(dust, diffuse, denoise);
  }
  float window = 1.-smoothstep(.39,.498,abs(uv.y-.5));
  float extinction = smoothstep(.002, .175, alt) * (1.-.48*low);
  vec3 radiance = night + dust * (.63 * milkyWay * window * extinction * darkness * (1.-.66*moonlight));
  if (moonlight > 0.) {
    float d = distance(dir,moon);
    radiance += vec3(.39,.57,.88) * moonlight * (.11 + .32*exp2(-d*11.) + .44*exp2(-d*88.));
  }
  if (sun.y > -.31) {
    // Broad blue scattering meets a thin warm band near the rising/setting
    // Sun. All falloffs are in world angles, independent of eye and FOV.
    float d = distance(dir,sun);
    float horizon = exp2(-alt*4.2);
    float dawn = smoothstep(-.31,-.06,sun.y) * (1.-smoothstep(.03,.36,sun.y));
    float towardSun = exp2(-1.65*d*d);
    vec3 zenith = mix(vec3(.16,.37,.69), vec3(.052,.277,.58), smoothstep(.05,.92,sun.y));
    vec3 day = mix(zenith,vec3(.77,.885,.96),horizon);
    day += vec3(.14,.12,.08) * exp2(-d*d*2.6);
    radiance = mix(radiance, day, daylight);
    vec3 dusk = mix(vec3(.55,.39,.55),vec3(.96,.387,.145),towardSun);
    radiance = mix(radiance,dusk,dawn*exp2(-alt*8.)*(.66+.34*towardSun));
    radiance += dawn*vec3(.34,.135,.048)*exp2(-alt*5.-d*3.5);
    vec3 glare = mix(vec3(1.,.69,.30),vec3(1.,.96,.87),smoothstep(-.035,.26,sun.y));
    float strength = smoothstep(-.095,.012,sun.y);
    float haze = .40*exp2(-d*4.) + .27*exp2(-d*21.) + .24*exp2(-d*106.);
    radiance = mix(radiance,glare,strength*haze);
    // Very fine, stable dithering on clear daytime gradients.
    radiance += daylight*(fract(52.982*fract(dot(gl_FragCoord.xy-viewportOrigin,vec2(.06711,.00584))))-.5)/255.;
  }
  color = vec4(radiance*exposure, 1.);
}`];

// Project a tangent plane per body, then reconstruct its visible hemisphere.
// This keeps the apparent diameter and terminator correct under head roll.
export const disc = [vertex + `
uniform vec3 center;
uniform float radius;
out vec3 tangent;
void main() {
  vec3 axis = abs(center.y) < .95 ? vec3(0.,1.,0.) : vec3(1.,0.,0.);
  vec3 right = normalize(cross(center,axis));
  vec3 up = cross(right,center);
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1)*2.-1.;
  tangent = 1.5*(corner.x*right + corner.y*up);
  gl_Position = projection * vec4(view*(center + radius*tangent),1.);
}`, fragment + `
in vec3 tangent;
uniform bool lunar;
uniform vec3 center, light;
uniform mat3 frame;
uniform highp sampler2D surface;
uniform float daylight, exposure, illumination;
void main() {
  float r = length(tangent);
  float aa = max(.0001,.55*fwidth(r));
  float cover = 1.-smoothstep(1.-aa,1.+aa,r);
  float depth = sqrt(max(0.,1.-r*r));
  vec3 rgb;
  if (lunar) {
    vec3 normal = normalize(tangent - center*depth);
    float cosine = dot(normal,light);
    float lit = smoothstep(-aa,aa,cosine);
    vec3 local = normal * frame;
    vec2 uv = vec2(.5+atan(local.y,local.x)/6.2831853, .5-asin(clamp(local.z,-1.,1.))/3.14159265);
    vec3 rock = texture(surface,uv).rgb;
    vec3 albedo = clamp(1.17*rock + .12, .2, 1.);
    float scatter = max(cosine,0.) / (max(cosine,0.) + depth + .001);
    vec3 earthshine = vec3(.096,.14,.222)*(1.-illumination);
    vec3 glow = vec3(1.,.99,.925)*(.64+.72*scatter);
    glow *= mix(vec3(1.,.48,.18),vec3(1.),smoothstep(.0,.23,center.y));
    rgb = albedo * mix(earthshine,glow,lit);
    rgb += (1.-lit)*vec3(.036,.061,.119)*(1.+2.*illumination*illumination);
    // In daylight blue foreground air fills the unilluminated part.
    rgb = mix(rgb,vec3(.96,.98,1.)*(.53+.48*albedo),daylight);
    cover *= mix(1.,.85*lit,daylight);
  } else {
    rgb = mix(vec3(1.,.84,.50),vec3(1.,1.,.974),smoothstep(.0,.13,center.y));
    rgb *= .98+.08*depth;
  }
  color = vec4(rgb*exposure*cover,cover);
}`];

// Oriented tangent planes on the celestial sphere. A small optical footprint
// keeps unresolved objects stable on a wide lens and vanishes as we zoom in.
export const deepSky = [vertex + `
layout(location = 1) in vec4 shape; // tangent radii, position angle, magnitude
layout(location = 2) in float kind;
uniform float focal;
out vec2 local;
out float altitude;
flat out float brightness;
flat out float material;
void main(){
  vec3 east = normalize(vec3(-position.y,position.x,0.));
  vec3 north = cross(position,east);
  float s = sin(shape.z), c = cos(shape.z);
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1)*2.-1.;
  local = corner * 3.;
  vec2 extent = shape.xy*focal;
  float blur = kind >= 0. ? mix(1.5,2.75,smoothstep(.25,3.,extent.x)) : 1.95;
  vec2 p = local * sqrt(extent*extent + blur*blur)/focal;
  vec3 dir = sky * (position - p.x*(s*east+c*north) + p.y*(c*east-s*north));
  altitude = dir.y;
  material = kind;
  brightness = clamp(exp2((6.-shape.w)*.17),.47,1.53);
  gl_Position = projection * vec4(view*dir,1.);
}`, fragment + `
uniform highp sampler2D fields;
uniform float gain, visibility, chroma;
in vec2 local;
in float altitude;
flat in float brightness;
flat in float material;
void main(){
  vec3 light;
  float dust = 0.;
  if (material >= 0.) {
    vec2 tile = vec2(mod(material,6.),floor(material/6.));
    vec3 field = texture(fields, (tile+.5+local/6.)/6.).rgb;
    light = field.r*vec3(.72,.19,.29) + field.g*vec3(.19,.58,.73);
    dust = field.b*.76;
  } else {
    float r2 = dot(local,local);
    if (material < -1.5) {
      light = vec3(1.,.86,.68) * (.49/(1.+22.*r2) + .105*exp2(-2.9*r2));
    } else {
      light = vec3(.55,.74,1.) * (.11*exp2(-2.4*r2) + .032*exp2(-.98*r2));
    }
  }
  float air = smoothstep(.001,.104,altitude) * (1.-.48*exp2(-5.2*max(0.,altitude)));
  light = mix(vec3(dot(light,vec3(.24,.66,.1))),light,chroma);
  color = vec4(max(light,vec3(0.))*brightness*air*gain,dust*air*visibility);
}`];

// Stars and unresolved planets share one optical profile in eye-buffer pixels.
const pointVertex = vertex + `
uniform vec4 viewport;
uniform float chroma;
uniform float sharpness;
flat out vec2 center;
flat out vec4 profile;
float pointScale(float focal, float depth){
  // Compensate part of the tangential projection stretch toward the lenses'
  // periphery. Keep the core narrow when moving through the centre.
  return clamp(pow(focal/780., .72), .87, 2.6) * min(1.32, inversesqrt(depth));
}
float preparePoint(vec4 clip, float mag, float size){
  center = viewport.xy + (.5 + .5 * clip.xy/clip.w) * viewport.zw;
  float bright = 1.-smoothstep(-.8, 4.9, mag);
  float baseSigma = max(.55, (.56 + bright*.60 + .13*(1.-smoothstep(3.,6.5,mag))) * size);
  // Keep a minimum width so a point crossing a pixel corner still illuminates
  // its neighbours during a turn.
  float sigma = max(.44, baseSigma * (1. - (.40-.12*bright)*sharpness));
  float haloSigma = mix(baseSigma, sigma, .42);
  // Preserve the integrated light of faint sources as their area shrinks.
  // Taper the correction on bright sources to avoid clipping their colour.
  float areaRatio = (baseSigma*baseSigma) / (sigma*sigma);
  float coreGain = mix(1., areaRatio, smoothstep(1.5,6.,mag));
  profile = vec4(.72135/(sigma*sigma), bright*(1.-.40*sharpness), 1./(haloSigma*haloSigma), coreGain);
  return ceil(7.*sigma + 20.*bright*haloSigma + 2.);
}
`;

const pointFragment = fragment + `
flat in vec2 center;
flat in vec4 profile;
float pointResponse(){
  // Use an unrounded centroid, even on GPUs that snap point sprite bounds.
  vec2 d = gl_FragCoord.xy - center;
  float rr = dot(d,d);
  // Integrate the core over a 2×2 grid inside the output pixel. This also
  // applies when the browser caps the XR layer at its native resolution.
  vec4 quadrants = vec4(d.x+d.y, d.x-d.y, -d.x+d.y, -d.x-d.y);
  float core = dot(exp2(-profile.x*(rr+.125+.5*quadrants)), vec4(.25));
  float wing = 1. / (1.+rr*profile.z*.125);
  float veil = profile.y * (.21*wing*wing + .048*exp2(-rr*profile.z*.018));
  return profile.w * core + veil;
}
`;

export const stars = [pointVertex + `
layout(location = 1) in float magnitude;
layout(location = 2) in vec3 tint;
layout(location = 3) in float seed;
uniform float time;
uniform float twinkle;
uniform float gain;
uniform float limit;
uniform float denoise;
uniform bool members;
flat out vec3 energy;
void main(){
  vec3 dir = sky * position;
  vec4 clip = projection * vec4(view * dir, 1.);
  float alt = dir.y;
  if (alt < .005 || clip.w < .01 || any(greaterThan(abs(clip.xy), vec2(clip.w*1.03)))) {
    gl_Position = vec4(2.,2.,2.,1.);
    gl_PointSize = 1.;
    return;
  }
  gl_Position = clip;
  // More extinction and faster, stronger scintillation close to the horizon.
  float air = min(16., 1./(alt+.028));
  float mag = magnitude + .136*max(0.,air-1.);
  float horizon = smoothstep(.005,.065,alt);
  float phase = seed * 657.08;
  float speed = 1.9+seed*4.;
  float flicker = sin(time*speed + phase)*.52 +
    sin(time*(speed*1.71+.49) + phase*5.2)*.32 +
    sin(time*(13.1-seed*2.2) + phase*.31)*.16;
  float faint = smoothstep(6.1, 8.7, mag) * denoise;
  float scintillation = 1. + twinkle*(1.-.9*faint)*(.14+.29*exp2(-alt*4.))*flicker;
  float f = viewport.w * projection[1][1] * .5;
  float size = pointScale(f,clip.w);
  gl_PointSize = preparePoint(clip,mag,size);
  float peak = min(1.55, 1.4*exp2(-.45 * (mag-1.88)));
  float fade = 1.-smoothstep(limit-1.45, limit+.1, mag);
  vec3 rgb = mix(vec3(1.), tint, chroma);
  rgb.gb *= 1. - vec2(.009,.023)*max(air-1.,0.);
  energy = max(vec3(.04),rgb) * (peak*scintillation*horizon*fade*gain*(1.-.55*faint));
  // For the cluster pass seed carries angular spacing. Resolve individual
  // specks gradually, leaving the integrated glow to the wide-field pass.
  if (members) energy *= 1.12*smoothstep(0.,11.,f*seed/size);
}`, pointFragment + `
flat in vec3 energy;
void main(){
  color = vec4(energy * pointResponse(), 0.);
}`];

// A steady point at normal scale, resolving continuously into a sunlit disc
// once the angular radius covers several pixels. Local +Y is projected north.
export const planets = [pointVertex + `
layout(location = 1) in vec3 pole;
layout(location = 2) in vec3 sunlight;
layout(location = 3) in vec3 tint;
layout(location = 4) in vec3 body; // tangent radius, visual magnitude, band type
uniform float focal;
out vec2 px;
flat out vec3 hue, light;
flat out vec4 shape;
flat out vec2 intensity;
void main(){
  vec4 clip = projection * vec4(view * position, 1.);
  if (clip.w < .01) {
    gl_Position = vec4(2.,2.,2.,1.);
    return;
  }
  vec3 right = normalize(cross(position,pole));
  vec3 up = cross(right,position);
  light = normalize(sunlight * mat3(right,up,-position));
  float tilt = dot(pole,-position);
  float air = min(16.,1./(position.y+.028))-1.;
  float mag = body.y + .136*max(0.,air);
  float diameter = preparePoint(clip,mag,pointScale(focal,clip.w));
  float radius = body.x*focal;
  float resolved = smoothstep(.85,3.1,radius);
  vec2 corner = vec2(gl_VertexID & 1,gl_VertexID >> 1)*2.-1.;
  // The disc and rings stay in their own tangent plane at every sharpness.
  px = corner*max(resolved < 1. ? .5*diameter : 0.,2.45*radius+2.);
  shape = vec4(radius,resolved,tilt,body.z);
  hue = mix(vec3(1.),tint,chroma);
  hue.gb *= 1.-vec2(.009,.023)*max(0.,air);
  intensity = vec2(min(2.15,1.35*exp2(-.34*(mag-1.8))),smoothstep(0.,.063,position.y));
  gl_Position = projection * vec4(view*(position+(px.x*right+px.y*up)/focal),1.);
}`, pointFragment + `
in vec2 px;
flat in vec3 hue, light;
flat in vec4 shape;
flat in vec2 intensity;
uniform float gain;
void main(){
  float radius = shape.x, resolved = shape.y, tilt = shape.z, bands = shape.w;
  vec3 point = resolved < 1. ? hue*intensity.x*pointResponse() : vec3(0.);
  vec4 disc = vec4(0.);
  if (resolved > 0.) {
    vec2 p = px/radius;
    float aa = .6/radius;
    float r = length(p);
    float cover = 1.-smoothstep(1.-aa,1.+aa,r);
    vec3 normal = vec3(p,sqrt(max(0.,1.-r*r)));
    float incidence = dot(light,normal);
    float lit = smoothstep(-aa,aa,incidence);
    float shading = .32+.68*sqrt(max(0.,incidence));
    vec3 surface = hue;
    if (bands > .5) {
      float lat = normal.y*sqrt(max(0.,1.-tilt*tilt))+normal.z*tilt;
      float belt = exp(-pow(abs(abs(lat)-.28)/.102,2.));
      float clouds = .05*sin(30.*lat)+.025*sin(74.*lat);
      surface *= 1. + smoothstep(3.,14.,radius)*(clouds-.19*lat*lat-
        belt*(bands < 1.5 ? vec3(.15,.31,.43) : vec3(.04,.09,.12)));
    }
    disc = vec4(surface*shading*lit*cover,lit*cover);
    // Intersect the ray with the equatorial plane of Saturn. Suppress the
    // far arc behind the globe and fade subpixel rings near an equinox.
    if (bands > 1.5) {
      float opening = max(.001,abs(tilt));
      float d = length(vec2(p.x,p.y/opening));
      float w = min(.24,aa/opening);
      float rings = .26*smoothstep(1.24-w,1.24+w,d) + .69*smoothstep(1.53-w,1.53+w,d)
                  - .89*smoothstep(1.95-w,1.95+w,d) + .68*smoothstep(2.03-w,2.03+w,d)
                  - .74*smoothstep(2.27-w,2.27+w,d);
      rings *= smoothstep(0.,1.,opening*radius)*(p.y*tilt < 0. ? 1. : 1.-cover);
      disc = mix(disc,vec4(.86,.78,.65,1.),clamp(rings,0.,1.));
    }
  }
  float fade = intensity.y*gain;
  color = vec4(mix(point,disc.rgb,resolved)*fade,disc.a*resolved*min(1.,fade));
}`];

// A narrow quad in the plane tangent to the sky. Perspective interpolation
// gives each fragment the time at which the moving head passed that point.
export const meteors = [vertex + `
layout(location = 1) in vec3 delta;
layout(location = 2) in vec3 tint;
layout(location = 3) in vec4 profile; // width, intensity, tail half-life, flare time
layout(location = 4) in float phase;
uniform float focal, exposure;
out vec3 path;
flat out vec4 shape;
flat out vec3 hue;
flat out float energy;
void main(){
  float radius = max(.00112*profile.x, .53/focal);
  float extent = length(delta) / radius;
  float margin = profile.w > 0. ? 44. : 12.;
  float side = gl_VertexID < 2 ? -margin : margin;
  float t = (gl_VertexID & 1) == 0 ? 0. : min(phase,1.) + margin/extent;
  vec3 normal = normalize(cross(position,delta));
  vec3 p = position + t*delta + side*radius*normal;
  gl_Position = projection * vec4(view*p,1.);
  path = vec3(t,side,p.y);
  shape = vec4(extent,phase,profile.zw);
  hue = tint;
  energy = profile.y*exposure;
}`, fragment + `
in vec3 path;
flat in vec4 shape;
flat in vec3 hue;
flat in float energy;
float square(float x){ return x*x; }
float burning(float t){
  return smoothstep(0.,.16,t) * (1.-smoothstep(.73,1.,t));
}
void main(){
  float phase = shape.y, fire = step(.01,shape.w);
  float t = min(path.x,phase);
  float age = phase-t;
  float flare = fire * exp2(-square((t-shape.w)*17.));
  float pulse = fire * exp2(-square((phase-shape.w)*17.));
  float decay = exp2(-age/shape.z) * (1.-smoothstep(.38,.65,age));
  // Thin, hot leading filament and a softer, cooling wake. The flare
  // remains at its point of emission as the head and fragments fly on.
  float r2 = square(path.y) + square((path.x-t)*shape.x);
  float core = exp2(-r2/(.38 + .90*decay + .84*flare));
  float wake = (.10 + .06*fire)*exp2(-r2/10.);
  vec3 light = (.56*core*mix(hue,vec3(1.),.26) + wake*hue) *
               decay * (1.+.85*flare) * burning(t);
  float train = .12 * fire * (1.+1.6*flare) * exp2(-age*3.3-r2/(3.+age*12.));
  light += mix(hue,vec3(1.,.48,.23),.52) * train * burning(t) * (1.-smoothstep(1.,1.6,age));

  float head = (square((path.x-phase)*shape.x) + square(path.y)) / (1.+1.5*pulse);
  vec3 nucleus = mix(hue,vec3(1.),.76) * (.74*exp2(-head*.48));
  vec3 halo = hue * (.19*exp2(-head*.054) + fire*.085*exp2(-head*.010));
  light += (nucleus + halo) * (1.+1.5*pulse) * burning(phase);
  color = vec4(light * energy * smoothstep(.005,.145,path.z), 0.);
}`];

// Screen-width ribbons give subpixel antialiasing even when the XR layer
// has no MSAA. The projected chord follows the great circle between stars.
export const constellationLines = [vertex + `
layout(location = 1) in vec3 endpoint;
uniform vec2 resolution;
uniform float stroke;
out float altitude;
out float edge;
void main(){
  vec3 start = sky * position, end = sky * endpoint;
  vec4 a = projection * vec4(view * start, 1.);
  vec4 b = projection * vec4(view * end, 1.);
  // Work in homogeneous coordinates so a star behind the eye can't flip
  // a segment across the viewport. Leave the stellar cores uncovered.
  vec2 delta = (b.xy*a.w - a.xy*b.w) * resolution * .5;
  float len = length(delta);
  vec2 axis = delta / max(.000001, len);
  float gap = min(2.4*stroke, .23*len/max(.001, a.w*b.w));
  bool first = (gl_VertexID & 1) == 0;
  float offset = (gl_VertexID < 2 ? -1. : 1.) * (.5*stroke + 1.);
  vec2 shift = axis * (first ? gap : -gap) + vec2(-axis.y,axis.x) * offset;
  gl_Position = first ? a : b;
  gl_Position.xy += shift * (2./resolution) * gl_Position.w;
  altitude = first ? start.y : end.y;
  edge = offset * gl_Position.w;
}`, fragment + `
uniform float stroke;
in float altitude;
in float edge;
void main(){
  float d = abs(edge * gl_FragCoord.w) - .5*stroke;
  float alpha = .62 * (1.-smoothstep(-.72,.72,d)) * smoothstep(.005,.105,altitude);
  color = vec4(vec3(.45,.75,1.) * alpha, alpha);
}`];

export const overlayLabels = [vertex + `
layout(location = 1) in vec4 rect;
layout(location = 2) in vec2 offset;
uniform vec2 scale;
uniform highp sampler2D atlas;
uniform bool preview, flatHorizon;
uniform highp sampler2D relief;
out vec2 uv;
flat out float opacity;
void main(){
  vec3 dir = sky * position;
  if (dir.y <= .04) {
    gl_Position = vec4(2.,2.,2.,1.);
    return;
  }
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  uv = (rect.xy + corner * rect.zw) / vec2(textureSize(atlas,0));
  vec2 size = rect.zw * scale;
  opacity = smoothstep(.04,.14,dir.y);
  if (!flatHorizon && dir.y < .33) {
    // Invert makeHorizon's cylindrical map. Check a patch just below the
    // name so the whole word fades before the mountains cut into it.
    vec2 cylinder = vec2(atan(dir.x,-dir.z), .025-dir.y/length(dir.xz));
    vec2 patchUV = vec2(.5,.75) + cylinder * vec2(1.,16.) / 6.2831853;
    float lod = log2(float(textureSize(relief,0).x)/128.);
    opacity *= 1. - smoothstep(.03,.36,textureLod(relief,patchUV,lod).a);
  }
  gl_Position = projection * vec4(view * dir, 1.);
  // A preview caption should leave the screen along with its marker.
  if (preview && gl_Position.w > .0) {
    vec2 margin = (1. - abs(gl_Position.xy/gl_Position.w)) / scale;
    opacity *= smoothstep(0.,32.,min(margin.x,margin.y));
  }
  gl_Position.xy += offset * vec2(2.,-2.) * scale * gl_Position.w;
  // In stereo, a name crossing one eye's edge must remain visible to the other.
  if (preview && gl_Position.w > .0) {
    vec2 margin = (1. - abs(gl_Position.xy/gl_Position.w)) / size;
    opacity *= smoothstep(.8, 1.15, min(margin.x, margin.y));
  }
  // Project the same anchor for each eye and keep the text upright.
  gl_Position.xy += (corner - .5) * vec2(2.,-2.) * size * gl_Position.w;
}`, fragment + `
uniform highp sampler2D atlas;
in vec2 uv;
flat in float opacity;
void main(){
  color = texture(atlas, uv, -.4) * opacity;
}`];

export const horizon = [vertex + `
layout(location = 1) in vec2 mapUV;
out vec2 uv;
out vec3 direction;
void main(){
  uv = mapUV;
  direction = position;
  gl_Position = projection * vec4(view * position, 1.);
}`, fragment + `
in vec2 uv;
in vec3 direction;
uniform sampler2D relief;
uniform float exposure;
uniform float daylight, moonlight;
uniform vec3 sun;
uniform bool flatHorizon;
void main(){
  vec4 terrain = texture(relief, uv);
  if (flatHorizon) {
    // Keep the distant floor in place below the astronomical horizon.
    float edge = max(.000001,fwidth(direction.y));
    terrain = vec4(.024,.048,.067,1.)*(1.-smoothstep(-.5*edge,.5*edge,direction.y));
  }
  float haze = smoothstep(.05,.25,terrain.b);
  vec3 day = terrain.rgb*vec3(2.2,1.97,1.46) + vec3(.033,.113,.102)*terrain.a;
  day += vec3(.19,.20,.25)*haze;
  if (flatHorizon) {
    float mist = exp2(54.*min(direction.y,0.));
    day += mist*mix(vec3(.52,.30,.19),vec3(.3,.42,.52),smoothstep(.0,.24,sun.y))*terrain.a;
  }
  day += vec3(.42,.22,.08) * exp2(-3.*distance(normalize(direction),sun)) * (.2+haze)*terrain.a;
  vec3 rgb = mix(terrain.rgb*(1.+.56*moonlight),day,daylight);
  color = vec4(rgb*exposure, terrain.a);
}`];

export const meadow = [vertex + `
layout(location = 1) in vec3 tint;
layout(location = 2) in float bend;
uniform vec3 eye;
uniform float time;
uniform float exposure;
uniform float daylight, moonlight;
uniform vec3 sun;
out vec3 albedo;
void main(){
  vec3 p = position;
  if (bend > 0.) {
    float phase = dot(p.xz, vec2(2.25, 1.22));
    float wind = .68*sin(time*1.14 + phase) + .32*sin(time*1.81 + phase*2.45);
    p.xz += vec2(.88,.45) * (bend*wind);
  }
  gl_Position = projection * vec4(view*(p-eye),1.);
  // Use the baked blade-to-blade variation for the sunlit greens too.
  vec3 leaf = vec3(tint.g*1.02 + tint.r*2.35, tint.g*4.7, tint.b*1.02);
  float facing = max(0.,dot(normalize(p-eye),sun));
  leaf *= vec3(1.,.93,.71) + facing*vec3(.28,.18,.12);
  leaf *= mix(vec3(1.44,.72,.50),vec3(1.),smoothstep(.0,.25,sun.y));
  leaf += vec3(.030,.055,.049) + min(1.,length(p.xz)/24.)*vec3(.018,.04,.093);
  albedo = mix(tint*(1.+.68*moonlight),leaf,daylight) * exposure;
}`, fragment + `
in vec3 albedo;
void main(){ color = vec4(albedo, 1.); }`];

// The same world-space flight and flash reach both eyes. Expand only the
// glow in camera space, keeping the depth of the insect for grass occlusion.
export const fireflies = [vertex + `
layout(location = 1) in vec4 seed;
uniform vec3 eye;
uniform float time, exposure, focal;
out vec2 offset;
flat out vec3 light;
void main(){
  float t = time * (.48 + .54*seed.z);
  vec3 p = position + vec3(
    .21*sin(t+seed.x) + .07*sin(2.13*t+seed.y),
    .078*sin(1.62*t+seed.y) + .034*cos(3.17*t+seed.x),
    .18*cos(.84*t+seed.x) + .09*sin(1.77*t-seed.y)
  );
  float phase = time*(1.25 + 1.12*seed.w) + seed.y + .51*sin(t+seed.x);
  float pulse = .5 + .5*cos(phase);
  pulse *= pulse;
  pulse *= pulse;
  vec3 center = view * (p-eye);
  float range = length(center);
  float power = pulse * (.87 + .13*sin(t*1.3+seed.y)) * smoothstep(.18,.55,range);
  if (power < .004 || center.z > -.035) {
    gl_Position = vec4(2.,2.,2.,1.);
    return;
  }
  vec3 hue = mix(vec3(.56,1.,.11),vec3(1.,.81,.08),fract(seed.x));
  light = hue * (1.18 * power * exposure / (1. + .012*range*range));
  // Keep a subpixel core visible in distant patches and low-resolution XR.
  float radius = length(vec2(.003 + .0018*seed.z, max(.9/focal,.00095) * -center.z));
  offset = (vec2(gl_VertexID & 1,gl_VertexID >> 1)*2.-1.) * 16.;
  center.xy += offset*radius;
  gl_Position = projection * vec4(center,1.);
}`, fragment + `
in vec2 offset;
flat in vec3 light;
void main(){
  float r2 = dot(offset,offset);
  float core = 1.45 * exp2(-r2);
  float glow = .34*exp2(-r2*.108) + .105*exp2(-r2*.024);
  color = vec4(light * (core+glow) + vec3(.14,.11,.18) * core * light.g, 0.);
}`];
