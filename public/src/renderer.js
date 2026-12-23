import {clamp, makeDome, planetNames, readCatalog} from './sky.js';
import {makeDeepSky, planetLayout, writePlanets} from './celestial.js';
import {makeFireflies, makeGround, makeHorizon, makeMeadow, visibleRanges} from './meadow.js';
import {createMeteorShower} from './meteors.js';
import {constellations} from '../data/constellations.js';
import {fontSize, layoutMarkers, makeOverlayAtlas, markerCapacity} from './overlays.js';
import * as shaders from './shaders.js';

export const defaultSharpness = 1;

function program(gl, sources) {
  const handle = gl.createProgram();
  sources.forEach((source, i) => {
    const shader = gl.createShader(i ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
    gl.attachShader(handle, shader);
    gl.deleteShader(shader);
  });
  gl.linkProgram(handle);
  if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(handle));
  const uniforms = {};
  for (let i = 0; i < gl.getProgramParameter(handle, gl.ACTIVE_UNIFORMS); i++) {
    const {name} = gl.getActiveUniform(handle, i);
    uniforms[name] = gl.getUniformLocation(handle, name);
  }
  return {handle, uniforms};
}

function upload(gl, {vertices, indices, quads, stream}, layout) {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, stream || gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, vertices, stream ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
  const stride = layout.reduce((a,b) => a+b);
  let offset = 0;
  layout.forEach((n, i) => {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, n, gl.FLOAT, false, stride*4, offset*4);
    if (quads) gl.vertexAttribDivisor(i, 1);
    offset += n;
  });
  if (indices) {
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  }
  gl.bindVertexArray(null);
  const type = indices instanceof Uint16Array ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT;
  const total = indices?.length ?? vertices.length/stride;
  const bytes = indices?.BYTES_PER_ELEMENT;
  return (count = total, first = 0) => {
    gl.bindVertexArray(vao);
    if (quads) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    else if (bytes) gl.drawElements(gl.TRIANGLES, count, type, first * bytes);
    else gl.drawArrays(gl.POINTS, 0, count);
  };
}

function createPlanets(gl) {
  const planets = program(gl,shaders.planets);
  const stride = planetLayout.reduce((a,b) => a+b);
  const vertices = new Float32Array(Object.keys(planetNames).length*stride);
  const stream = gl.createBuffer();
  const draw = upload(gl,{vertices,stream,quads:true},planetLayout);
  let lastSky, count;
  return (usePointSource, sky, focal, settings) => {
    if (lastSky !== sky) {
      lastSky = sky;
      count = writePlanets(vertices,sky.planets);
      gl.bindBuffer(gl.ARRAY_BUFFER,stream);
      if (count) gl.bufferSubData(gl.ARRAY_BUFFER,0,vertices,0,count*stride);
    }
    if (!count) return;
    const u = usePointSource(planets);
    gl.uniform1f(u.focal,focal);
    gl.uniform1f(u.gain,Math.sqrt(settings.exposure)*sky.darkness*(1-.23*sky.moonlight));
    draw(count);
  };
}

function createMeteors(gl) {
  const streaks = program(gl, shaders.meteors);
  const stream = gl.createBuffer();
  const layout = [3,3,3,4,1];
  const stride = layout.reduce((a,b) => a+b);
  // At most one regular birth per 80 ms on average, with a few seconds
  // of history plus room for clustered births and fireball fragments.
  const capacity = 96;
  const vertices = new Float32Array(capacity*stride);
  const draw = upload(gl, {vertices, quads:true, stream}, layout);
  let shower, last, count;
  return (use, seconds, settings, view, sky, focal) => {
    if (!settings.meteors || !sky.darkness) {
      shower = null;
      return;
    }
    // Simulate and upload just once per frame, even in stereo.
    if (!shower || last !== seconds) {
      shower ??= createMeteorShower();
      last = seconds;
      count = 0;
      for (const m of shower(seconds,view,sky.stars)) {
        if (count === capacity) break;
        if (m.phase <= 0) continue;
        const i = count++ * stride;
        vertices.set(m.start,i);
        vertices.set(m.delta,i+3);
        vertices.set(m.tint,i+6);
        vertices[i+9] = m.radius;
        vertices[i+10] = m.power;
        vertices[i+11] = m.trail;
        vertices[i+12] = m.flare;
        vertices[i+13] = m.phase;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, stream);
      if (count) gl.bufferSubData(gl.ARRAY_BUFFER, 0, vertices, 0, count*stride);
    }
    if (!count) return;
    const u = use(streaks);
    gl.uniform1f(u.focal, focal);
    gl.uniform1f(u.exposure, Math.sqrt(settings.exposure)*sky.darkness);
    draw(count);
  };
}

function createOverlays(gl, catalog, horizon) {
  const lines = [], labels = [];
  const {atlas,cells} = makeOverlayAtlas();
  const star = i => catalog.vertices.subarray(i*8, i*8+3);
  for (const {id,anchor,lines:edges} of constellations) {
    for (const [a,b] of edges) lines.push(...star(a), ...star(b));
    labels.push(...anchor,...cells.get(id).rect,0,0);
  }
  const map = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, map);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  const strokes = program(gl, shaders.constellationLines);
  const names = program(gl, shaders.overlayLabels);
  const drawLines = upload(gl, {vertices:new Float32Array(lines), quads:true}, [3,3]);
  const drawNames = upload(gl, {vertices:new Float32Array(labels), quads:true}, [3,4,2]);
  const stream = gl.createBuffer(), vertices = new Float32Array(markerCapacity*9);
  const drawMarkers = upload(gl, {vertices,stream,quads:true}, [3,4,2]);
  let lastTime, lastMode, lastSky, count;

  return (use, sky, {width,height,pixelRatio}, projection, view, seconds, settings, zoom) => {
    const mode = settings.overlayMode ?? 'constellations';
    // Keep angular size stable in XR and cap text size when zooming on a screen.
    const focal = height * projection[5] * .5;
    const size = .024 * focal / zoom;
    const pixels = pixelRatio
      ? clamp(size, clamp(height*.024, 11*pixelRatio, 14*pixelRatio), 22*pixelRatio)
      : size;
    if (mode === 'constellations') {
      const u = use(strokes);
      gl.uniformMatrix3fv(u.sky, false, sky.stars);
      gl.uniform2f(u.resolution, width, height);
      gl.uniform1f(u.stroke, Math.max(1, pixels*.068));
      drawLines();
    } else if (seconds !== lastTime || mode !== lastMode || sky !== lastSky) {
      lastTime = seconds;
      lastMode = mode;
      lastSky = sky;
      count = layoutMarkers(vertices,cells,mode,sky,view,focal*fontSize/pixels);
      gl.bindBuffer(gl.ARRAY_BUFFER,stream);
      if (count) gl.bufferSubData(gl.ARRAY_BUFFER,0,vertices,0,count*9);
    }
    const u = use(names);
    gl.uniformMatrix3fv(u.sky, false, sky.stars);
    gl.uniform2f(u.scale, pixels/(fontSize*width), pixels/(fontSize*height));
    gl.uniform1i(u.preview, pixelRatio ? 1 : 0);
    gl.uniform1i(u.flatHorizon,settings.flatHorizon ? 1 : 0);
    gl.bindTexture(gl.TEXTURE_2D, map);
    gl.uniform1i(u.atlas, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, horizon);
    gl.uniform1i(u.relief, 1);
    gl.activeTexture(gl.TEXTURE0);
    if (mode === 'constellations') drawNames();
    else drawMarkers(count);
  };
}

async function asset(name) {
  const response = await fetch(new URL('../data/' + name, import.meta.url));
  if (!response.ok) throw Error('无法载入 ' + name);
  return response;
}

async function texture(gl, name, width, source) {
  const mono = name === 'milkyway-16k';
  const blob = source ?? await (await asset(name.endsWith('.jpg') ? name : name + '.webp')).blob();
  const opts = {colorSpaceConversion: 'none', premultiplyAlpha: 'premultiply'};
  if (mono && width < 16384) {
    opts.resizeWidth = width;
    opts.resizeHeight = width * 9 / 64;
    opts.resizeQuality = 'high';
  } else if (name === 'horizon' && gl.getParameter(gl.MAX_TEXTURE_SIZE) < 8192) {
    opts.resizeWidth = 4096;
    opts.resizeHeight = 256;
  }
  const bitmap = await createImageBitmap(blob, opts);
  if (mono && (bitmap.width !== width || bitmap.height !== width * 9 / 64)) {
    bitmap.close();
    throw Error('银河亮度图的解码尺寸与请求不符');
  }
  const handle = gl.createTexture();
  try {
    gl.bindTexture(gl.TEXTURE_2D, handle);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    // Leave at least 8 texels per nebula so neighbouring tiles never mix.
    if (name === 'nebulae') gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 5);
    gl.texImage2D(gl.TEXTURE_2D, 0, mono ? gl.R8 : gl.RGBA, mono ? gl.RED : gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    gl.generateMipmap(gl.TEXTURE_2D);
    if (gl.getError() !== gl.NO_ERROR) throw Error('纹理超出显存限制');
    return handle;
  } catch (error) {
    gl.deleteTexture(handle);
    throw error;
  } finally {
    bitmap.close();
  }
}

async function luminanceTexture(gl, maxSize) {
  const fallback = {handle:null, width:0};
  let blob;
  try {
    blob = await (await asset('milkyway-16k.png')).blob();
  } catch (error) {
    console.warn('银河亮度图加载失败，使用兼容模式', error.message);
    return fallback;
  }
  for (const width of [16384,8192,4096]) {
    if (width > maxSize) continue;
    try {
      const handle = await texture(gl,'milkyway-16k',width,blob);
      return {handle, width};
    } catch (error) {
      if (gl.isContextLost()) throw error;
      console.warn('银河亮度纹理降级', width, error.message);
    }
  }
  return fallback;
}

export function createPanelSurface(gl) {
  const {handle, uniforms:u} = program(gl, shaders.xrPanel);
  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  let width, height;
  return {
    update(canvas) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      if (width !== canvas.width || height !== canvas.height) {
        width = canvas.width;
        height = canvas.height;
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
      }
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    },
    draw(view, panel, pixelsPerMeter, pointers) {
      // Reuse this eye's viewport immediately after the scene pass.
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(handle);
      gl.uniformMatrix4fv(u.projection, false, view.projectionMatrix);
      gl.uniformMatrix4fv(u.view, false, view.transform.inverse.matrix);
      gl.uniformMatrix4fv(u.panel, false, panel);
      gl.uniform2f(u.size, width/pixelsPerMeter, height/pixelsPerMeter);
      gl.uniform4fv(u.pointers, pointers);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(u.image, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disable(gl.BLEND);
    },
    dispose() {
      gl.deleteTexture(texture);
      gl.deleteProgram(handle);
    },
  };
}

export async function createRenderer(canvas) {
  const gl = canvas.getContext('webgl2', {
    alpha: false, antialias: true, depth: true, stencil: false,
    powerPreference: 'high-performance', preserveDrawingBuffer: false,
  });
  if (!gl) throw Error('无法启用 WebGL 2，请打开浏览器的图形加速');
  gl.disable(gl.DITHER);
  const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const full = maxSize >= 8192;
  const data = asset('hyg.bin').then(r => r.arrayBuffer()).then(readCatalog);
  const textFont = document.fonts.load('40px StarText','天蝎座').catch(() => {});
  const map = full ? texture(gl, 'galaxy-8k').catch(() => texture(gl, 'galaxy-4k')) : texture(gl, 'galaxy-4k');
  const relief = texture(gl, 'horizon');
  const lunarMap = texture(gl, 'lroc_color_2k.jpg');
  const fields = texture(gl, 'nebulae');
  const skyProgram = program(gl, shaders.dome);
  const discProgram = program(gl, shaders.disc);
  const starsProgram = program(gl, shaders.stars);
  const deepProgram = program(gl, shaders.deepSky);
  const groundProgram = program(gl, shaders.meadow);
  const fireflyProgram = program(gl, shaders.fireflies);
  const horizonProgram = program(gl, shaders.horizon);
  const drawSky = upload(gl, makeDome(), [3,2]);
  const deep = makeDeepSky();
  const drawDeepSky = upload(gl, {vertices:deep.patches,quads:true}, [3,4,1]);
  const drawMembers = upload(gl, {vertices:deep.members}, [3,1,3,1]);
  const drawPlanets = createPlanets(gl);
  const drawHills = upload(gl, makeHorizon(), [3,2]);
  const drawGround = upload(gl, makeGround(), [3,3,1]);
  const grass = makeMeadow();
  const groups = grass.groups;
  const drawGrass = upload(gl, grass, [3,3,1]);
  const drawFireflies = upload(gl, makeFireflies(), [3,4]);
  const [catalog, galaxy, horizon, moonMap, nebulaMap] = await Promise.all([data, map, relief, lunarMap, fields, textFont]);
  const drawOverlay = createOverlays(gl, catalog, horizon);
  // Decode the 16K scalar field after releasing the RGB ImageBitmaps. R8
  // limits the GPU cost to 48 MiB including its mip chain at full resolution.
  const flux = await luminanceTexture(gl, maxSize);
  const drawStars = upload(gl, catalog, [3,1,3,1]);
  const drawMeteors = createMeteors(gl);
  const brightCount = catalog.brightCount;
  function draw({projection, view, eye, viewport, zoom = 1}, seconds, settings, sky) {
    const {sun, moon, daylight, darkness, moonlight} = sky;
    const {x,y,width,height} = viewport;
    const focal = height*projection[5]*.5;
    gl.viewport(x,y,width,height);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(x,y,width,height);
    gl.depthMask(true);
    gl.clearColor(.006,.01,.02,1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);

    function use(p) {
      gl.useProgram(p.handle);
      const u = p.uniforms;
      gl.uniformMatrix4fv(u.projection, false, projection);
      gl.uniformMatrix3fv(u.view, false, view);
      return u;
    }
    function usePointSource(p) {
      const u = use(p);
      gl.uniform4f(u.viewport, x,y,width,height);
      gl.uniform1f(u.chroma, settings.chroma);
      gl.uniform1f(u.sharpness, settings.sharpness ?? defaultSharpness);
      return u;
    }
    function lighting(u) {
      gl.uniform3fv(u.sun,sun.direction);
      gl.uniform1f(u.daylight,daylight);
      gl.uniform1f(u.moonlight,moonlight);
      gl.uniform1f(u.exposure,settings.exposure);
    }
    let u = use(skyProgram);
    lighting(u);
    gl.uniform2f(u.viewportOrigin,x,y);
    gl.uniform3fv(u.moon,moon.direction);
    gl.uniform1f(u.darkness,darkness);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, galaxy);
    gl.uniform1i(u.galaxy, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, flux.handle || galaxy);
    gl.uniform1i(u.lightMap, 1);
    gl.uniform1i(u.hasLight, flux.handle ? 1 : 0);
    gl.uniform1f(u.denoise, settings.denoise ?? 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniformMatrix3fv(u.sky, false, sky.dust);
    gl.uniform1f(u.milkyWay, settings.galaxy);
    drawSky();

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (darkness > 0) {
      // Dust can absorb background light, while foreground stars, planets
      // and the lunar disc remain in front of it. No label state is involved.
      u = use(deepProgram);
      gl.uniformMatrix3fv(u.sky,false,sky.stars);
      gl.uniform1f(u.focal,focal);
      gl.uniform1f(u.gain,settings.exposure*darkness*(1-.66*moonlight));
      gl.uniform1f(u.visibility,darkness*(1-.66*moonlight));
      gl.uniform1f(u.chroma,settings.chroma);
      gl.bindTexture(gl.TEXTURE_2D,nebulaMap);
      gl.uniform1i(u.fields,0);
      drawDeepSky();

      gl.blendFunc(gl.ONE, gl.ONE);
      u = usePointSource(starsProgram);
      gl.uniformMatrix3fv(u.sky, false, sky.stars);
      gl.uniform1f(u.time, seconds);
      gl.uniform1f(u.twinkle, settings.twinkle);
      gl.uniform1f(u.gain, settings.stars * Math.sqrt(settings.exposure) * darkness * (1-.32*moonlight));
      gl.uniform1f(u.limit, settings.naked ? 7.45 : 9);
      gl.uniform1f(u.denoise, settings.denoise ?? 1);
      gl.uniform1i(u.members,0);
      drawStars(settings.naked ? brightCount : undefined);
      if (!settings.naked) {
        gl.uniform1i(u.members,1);
        gl.uniform1f(u.twinkle,0);
        drawMembers();
      }
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      drawPlanets(usePointSource,sky,focal,settings);
    }
    if (sun.up || moon.up) {
      u = use(discProgram);
      gl.bindVertexArray(null);
      gl.bindTexture(gl.TEXTURE_2D,moonMap);
      gl.uniform1i(u.surface,0);
      gl.uniform1f(u.daylight,daylight);
      gl.uniform1f(u.exposure,settings.exposure);
      gl.uniform3fv(u.light,moon.light);
      gl.uniform1f(u.illumination,moon.illumination);
      gl.uniformMatrix3fv(u.frame,false,moon.frame);
      for (const body of [sun,moon]) {
        if (!body.up) continue;
        gl.uniform1i(u.lunar,body === moon ? 1 : 0);
        gl.uniform3fv(u.center,body.direction);
        gl.uniform1f(u.radius,Math.tan(body.radius));
        gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
      }
    }
    if (settings.constellations) {
      drawOverlay(use, sky, viewport, projection, view, seconds, settings, zoom);
    }
    gl.blendFunc(gl.ONE, gl.ONE);
    drawMeteors(use, seconds, settings, view, sky, focal);
    // The quick altitude bound assumes an axis-aligned projection. For
    // rotated eye frusta let the GPU clip the terrain instead.
    const oblique = projection[3] || projection[7] || projection[1] || projection[4];
    const up = view[4], right = view[3], back = view[5];
    const minY = -back + (right*projection[8]-Math.abs(right))/projection[0]
                       + (up*projection[9]-Math.abs(up))/projection[5];
    const maxRay = Math.hypot(1,(1+Math.abs(projection[8]))/projection[0],
      (1+Math.abs(projection[9]))/projection[5]);
    if (oblique || minY < .3*maxRay) {
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      u = use(horizonProgram);
      lighting(u);
      gl.uniform1i(u.flatHorizon,settings.flatHorizon ? 1 : 0);
      gl.bindTexture(gl.TEXTURE_2D, horizon);
      gl.uniform1i(u.relief, 0);
      drawHills();
    }
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
    u = use(groundProgram);
    lighting(u);
    gl.uniform1f(u.time, seconds);
    gl.uniform3fv(u.eye, eye);
    if (oblique || minY < .01*maxRay) drawGround();
    for (const range of visibleRanges(groups, view, projection, eye)) drawGrass(range.count, range.first);
    if (settings.fireflies && darkness > 0) {
      // Keep depth testing against the meadow, but let overlapping glows add.
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      u = use(fireflyProgram);
      gl.uniform1f(u.time, seconds);
      gl.uniform3fv(u.eye, eye);
      gl.uniform1f(u.exposure, settings.exposure*darkness);
      gl.uniform1f(u.focal, focal);
      drawFireflies();
      gl.disable(gl.BLEND);
      gl.depthMask(true);
    }
    gl.bindVertexArray(null);
    gl.disable(gl.SCISSOR_TEST);
  }
  return {gl, draw, lightWidth:flux.width};
}
