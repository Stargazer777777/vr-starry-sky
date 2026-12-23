import {DEG, clamp, heightForPosture, multiply, rotate, viewRotation} from './sky.js';
import {createXRPanel, isDown} from './xr-panel.js';
import {layerRequests} from './resolution.js';

function allocate(session, gl, low, factor) {
  const layer = new XRWebGLLayer(session, gl, {
    alpha: false, stencil: false, depth: true, ignoreDepthValues: true,
    antialias: !low, framebufferScaleFactor: factor,
  });
  if ('fixedFoveation' in layer) {
    try { layer.fixedFoveation = low ? .45 : 0; } catch { /* read-only */ }
  }
  return layer;
}

// Turn about the current head centre, even after the viewer has leaned
// away from the original anchor. The world position of the head stays fixed.
export function turnAnchor(anchor, head, angle) {
  const [x,,z] = rotate(viewRotation(angle,0), anchor.x-head.x, 0, anchor.z-head.z);
  return {x:head.x+x, y:anchor.y, z:head.z+z};
}

function unit(v) {
  const length = Math.hypot(...v);
  return v.map(x => x/length);
}

function cross([a,b,c], [x,y,z]) {
  return [b*z-c*y, c*x-a*z, a*y-b*x];
}

function transpose([a,b,c,d,e,f,g,h,i]) {
  return [a,d,g, b,e,h, c,f,i];
}

// Keep the extra magnification centred on a stable direction in tracking
// space. Small head movements still move the image at normal viewing speed.
// Compute this once per frame, before stick yaw and the two eye projections.
export function steadyZoomView(state, h, zoom, dt) {
  if (zoom <= 1) {
    state.axis = null;
    return;
  }
  const back = [h[8],h[9],h[10]];
  if (!state.axis || dt <= 0) {
    state.axis = back;
    return;
  }
  const offset = state.axis.map((v,i) => v-back[i]);
  const distance = Math.hypot(...offset);
  if (distance < 1e-8) return;

  // On the unit sphere, chord length approximates radians in this small
  // window. Ease into a pan, limiting the remaining catch-up to 4° on screen.
  const radius = .25*DEG;
  if (distance > radius) {
    const excess = Math.min((distance-radius)*Math.exp(-dt/.035), 4*DEG/zoom);
    const keep = (radius+excess)/distance;
    state.axis = unit(back.map((v,i) => v+keep*offset[i]));
  }
  const z = unit(state.axis.map((v,i) => v+(back[i]-v)/zoom));
  // Rebuild the basis using live head roll, including at the zenith.
  const x = unit(cross([h[4],h[5],h[6]],z));
  const y = cross(z,x);
  return [x[0],y[0],z[0], x[1],y[1],z[1], x[2],y[2],z[2]];
}

// Magnify around the viewer's forward direction before applying each eye's
// rotation. Scaling the eye projections independently splits the target on
// headsets whose displays angle outwards. Leave the runtime matrices intact.
function zoomProjection(native, eyeFromHead, zoom) {
  const projection = new Float32Array(native);
  for (let col=0; col<3; col++) {
    const scale = col === 2 ? 1 : zoom;
    for (let row=0; row<4; row++) {
      projection[col*4+row] = scale * (native[row] * eyeFromHead[col*3]
        + native[4+row] * eyeFromHead[col*3+1] + native[8+row] * eyeFromHead[col*3+2]);
    }
  }
  return projection;
}

export function cameraForEye(xrView, viewport, anchor, posture, turn, zoom = 1, viewer, steadyView) {
  const m = xrView.transform.inverse.matrix;
  let tracked = [m[0],m[1],m[2], m[4],m[5],m[6], m[8],m[9],m[10]];
  let projection = xrView.projectionMatrix;
  let {x,y,z} = xrView.transform.position;
  if (zoom > 1) {
    const {matrix:h, position:head} = viewer;
    // Only the physical pose determines the angle of each lens.
    const headBasis = [h[0],h[1],h[2], h[4],h[5],h[6], h[8],h[9],h[10]];
    const eyeFromHead = multiply(tracked,headBasis);
    projection = zoomProjection(projection,eyeFromHead,zoom);
    tracked = transpose(headBasis);
    let offset = [x-head.x,y-head.y,z-head.z];
    if (steadyView) {
      // Carry each eye's head-local offset into the stabilised basis.
      offset = rotate(transpose(steadyView),...rotate(tracked,...offset));
      tracked = steadyView;
    }
    // Keep near stereo disparity unchanged at the longer focal length.
    x = head.x + offset[0]/zoom;
    y = head.y + offset[1]/zoom;
    z = head.z + offset[2]/zoom;
  }
  x -= anchor.x;
  z -= anchor.z;
  y = Math.max(.095, heightForPosture(posture) + (y-anchor.y));
  // Apply yaw before head pitch/roll. Its inverse maps the tracked eye
  // positions into the meadow, keeping the stereo baseline head-relative.
  const view = turn ? multiply(tracked,turn) : tracked;
  const eye = turn ? [turn[0]*x-turn[6]*z, y, turn[6]*x+turn[0]*z] : [x,y,z];
  return {view, projection, eye, viewport, zoom};
}

export function adjustFromSticks(inputs, dt, observation, stick, panelOpen = false, leftSelect) {
  const deadZone = v => Math.abs(v) > .28 ? (v - Math.sign(v)*.28)/.72 : 0;
  let angle = 0, seek = 0, vertical = 0, down = false, zooming = false;
  for (const input of inputs) {
    if (input.hand) continue;
    const horizontal = deadZone(input.gamepad?.axes?.[2] ?? 0);
    if (input.handedness === 'left') {
      const buttons = input.gamepad?.buttons;
      zooming = !panelOpen && (input === leftSelect || isDown(buttons?.[0]));
      down = isDown(buttons?.[3]);
      seek = horizontal;
      vertical = deadZone(-(input.gamepad?.axes?.[3] ?? 0));
    } else if (input.handedness === 'right') {
      angle = horizontal * dt * 45 * DEG;
    }
  }
  if (zooming) {
    // Equal stick travel gives the same zoom ratio at every power and frame rate.
    stick.power = clamp((stick.power ?? 4) * 2**(vertical * dt * 1.5), 2, 64);
  }
  stick.zoom = zooming ? stick.power : 1;
  if (!zooming && down && !stick.pressed) observation.now();
  stick.pressed = down;
  // Don't turn a diagonal zoom gesture into a time jump on trigger release.
  if (down || (zooming && (seek || vertical))) stick.waitForCenter = true;
  else if (!seek && !vertical) stick.waitForCenter = false;
  if (!panelOpen && !zooming && seek && !stick.waitForCenter) observation.shift(seek*dt*.48*3600000);
  return panelOpen ? 0 : angle / stick.zoom;
}

export async function enterVR(renderer, settings, onState, onReport, controls) {
  const {gl, draw} = renderer;
  const {observation} = controls;
  const stick = {};
  const aim = {};
  const session = await navigator.xr.requestSession('immersive-vr');
  let active = true, anchor = null;
  let yaw = 0, turn;
  let frames = 0, elapsed = 0, last, resolution = '';
  let baseEyeWidth, current, pending;
  let panel;
  onState(true);
  session.addEventListener('end', () => {
    active = false;
    panel?.dispose();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    onState(false);
    if (resolution) onReport({resolution, fps:elapsed > 0 ? frames*1000/elapsed : null,
      scale:current.factor, quality:current.tier});
  }, {once:true});

  try {
    await gl.makeXRCompatible();
    const space = await session.requestReferenceSpace('local');
    const reset = () => { anchor = null; aim.axis = null; };
    space.addEventListener('reset', reset);
    session.addEventListener('visibilitychange', () => { last = undefined; });
    panel = createXRPanel(gl,session,space,settings,controls,reset);
    function changeLayer() {
      let failure;
      for (const {tier,factor} of layerRequests(settings.quality,baseEyeWidth)) {
        const low = tier === '2k';
        // The initial 1x layer can already have the full 8K width.
        if (current?.factor === factor && current.low === low) {
          current.tier = tier;
        } else {
          try {
            const layer = allocate(session,gl,low,factor);
            session.updateRenderState({baseLayer:layer, depthNear:.035, depthFar:150});
            pending = {layer,tier,low,factor};
          } catch (error) { failure = error; continue; }
        }
        if (baseEyeWidth && tier !== settings.quality) {
          settings.quality = tier;
          panel.qualityFailed();
        }
        return;
      }
      throw failure;
    }
    changeLayer();
    if (session.supportedFrameRates?.includes(72) && session.updateTargetFrameRate) {
      session.updateTargetFrameRate(72).catch(() => {});
    }
    function frame(now, xrFrame) {
      if (!active) return;
      session.requestAnimationFrame(frame);
      const pose = xrFrame.getViewerPose(space);
      if (!pose) { last = undefined; return; }
      if (!anchor) anchor = pose.transform.position;
      // updateRenderState takes effect on a subsequent XR frame. Never bind a
      // pending framebuffer, and report only frames at the current resolution.
      if (pending && pending.layer === session.renderState.baseLayer) {
        current = pending;
        pending = null;
        resolution = '';
        frames = elapsed = 0;
        last = undefined;
      }
      if (!current) return;
      const {layer,tier,factor} = current;
      observation.tick();
      const showPanel = panel.update(now,xrFrame,pose,resolution);
      const dt = last != null && now > last ? now-last : 0;
      let zoom = 1;
      if (session.visibilityState === 'visible') {
        if (dt) { frames++; elapsed += dt; }
        const delta = adjustFromSticks(session.inputSources || [], Math.min(dt,100)/1000,
          observation, stick, panel.open, panel.leftSelect);
        zoom = stick.zoom;
        if (delta) {
          anchor = turnAnchor(anchor, pose.transform.position, delta);
          yaw = (yaw + delta) % (2*Math.PI);
          turn = viewRotation(yaw,0);
        }
      }
      const steadyView = steadyZoomView(aim,pose.transform.matrix,zoom,dt/1000);
      last = now;
      gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
      let measured = false;
      for (const xrView of pose.views) {
        const viewport = layer.getViewport(xrView);
        if (!viewport) continue;
        // Calibrate once per session. A browser may cap a larger request, so
        // never use the resulting viewport to repeatedly increase the scale.
        if (!baseEyeWidth && viewport.width > 0) {
          baseEyeWidth = viewport.width / factor;
          measured = true;
        }
        if (!resolution) resolution = viewport.width + ' × ' + viewport.height;
        const camera = cameraForEye(xrView, viewport, anchor, settings.posture, turn, zoom, pose.transform, steadyView);
        draw(camera, now/1000, settings, observation.sky);
        if (showPanel && zoom === 1) panel.draw(xrView);
      }
      if (!pending && baseEyeWidth && (measured || settings.quality !== tier)) {
        try { changeLayer(); }
        catch {
          settings.quality = tier;
          panel.qualityFailed();
        }
      }
    }
    session.requestAnimationFrame(frame);
  } catch (error) {
    if (active) await session.end().catch(() => {});
    throw error;
  }
}
