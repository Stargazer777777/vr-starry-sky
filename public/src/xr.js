import {DEG, clamp, heightForPosture, multiply, rotate, viewRotation} from './sky.js';
import {createXRPanel} from './xr-panel.js';

export function scales(quality, native) {
  if (quality === 'smooth') return [1, .86];
  const reference = Number.isFinite(native) && native > 0 ? native : 1.35;
  const high = clamp(reference * 1.1, 1.5, 1.8);
  const smaller = clamp(reference, 1, 1.4);
  // Requests are upper bounds: some browsers cap both tiers at the same
  // native size. Only layer.getViewport(view) describes the actual eye.
  const factors = quality === 'max' ? [2, high, smaller, 1] : [high, smaller, 1];
  return [...new Set(factors)];
}

function allocate(session, gl, quality) {
  let native;
  try { native = XRWebGLLayer.getNativeFramebufferScaleFactor?.(session); } catch { /* optional */ }
  let failure;
  for (const factor of scales(quality, native)) {
    try {
      const layer = new XRWebGLLayer(session, gl, {
        alpha: false, stencil: false, depth: true, ignoreDepthValues: true,
        antialias: quality !== 'smooth', framebufferScaleFactor: factor,
      });
      if ('fixedFoveation' in layer) {
        try { layer.fixedFoveation = quality === 'smooth' ? .45 : 0; } catch { /* read-only */ }
      }
      return {layer, factor};
    } catch (error) { failure = error; }
  }
  throw failure;
}

// Turn about the current head centre, even after the viewer has leaned
// away from the original anchor. The world position of the head stays fixed.
export function turnAnchor(anchor, head, angle) {
  const [x,,z] = rotate(viewRotation(angle,0), anchor.x-head.x, 0, anchor.z-head.z);
  return {x:head.x+x, y:anchor.y, z:head.z+z};
}

export function cameraForEye(xrView, viewport, anchor, posture, turn) {
  const m = xrView.transform.inverse.matrix;
  const tracked = [m[0],m[1],m[2], m[4],m[5],m[6], m[8],m[9],m[10]];
  const p = xrView.transform.position;
  const y = Math.max(.095, heightForPosture(posture) + (p.y-anchor.y));
  const x = p.x-anchor.x, z = p.z-anchor.z;
  // Apply yaw before head pitch/roll. Its inverse maps the tracked eye
  // positions into the meadow, keeping the stereo baseline head-relative.
  const view = turn ? multiply(tracked,turn) : tracked;
  const eye = turn ? [turn[0]*x-turn[6]*z, y, turn[6]*x+turn[0]*z] : [x,y,z];
  return {view, projection: xrView.projectionMatrix, eye, viewport};
}

export function adjustFromSticks(inputs, dt, observation, stick, panelOpen = false) {
  const deadZone = v => Math.abs(v) > .28 ? (v - Math.sign(v)*.28)/.72 : 0;
  let angle = 0, seek = 0, down = false;
  for (const input of inputs) {
    if (input.hand) continue;
    const horizontal = deadZone(input.gamepad?.axes?.[2] ?? 0);
    if (input.handedness === 'left') {
      const button = input.gamepad?.buttons?.[3]; // xr-standard primary thumbstick
      down = !!button?.pressed || button?.value >= .5;
      seek = horizontal;
    } else if (input.handedness === 'right') {
      angle = horizontal * dt * 45 * DEG;
    }
  }
  if (down && !stick.pressed) observation.now();
  stick.pressed = down;
  // Clicking while tilted must not immediately move away from real time.
  if (down) stick.waitForCenter = true;
  else if (!seek) stick.waitForCenter = false;
  if (!panelOpen && seek && !stick.waitForCenter) observation.shift(seek*dt*.48*3600000);
  return panelOpen ? 0 : angle;
}

export async function enterVR(renderer, settings, onState, onReport, controls) {
  const {gl, draw} = renderer;
  const {observation} = controls;
  const stick = {};
  const session = await navigator.xr.requestSession('immersive-vr');
  let active = true, anchor = null;
  let yaw = 0, turn;
  let frames = 0, elapsed = 0, last, resolution = '', scale;
  let panel;
  onState(true);
  session.addEventListener('end', () => {
    active = false;
    panel?.dispose();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    onState(false);
    if (resolution) onReport({resolution, fps:elapsed > 0 ? frames*1000/elapsed : null, scale});
  }, {once:true});

  try {
    await gl.makeXRCompatible();
    const space = await session.requestReferenceSpace('local');
    const reset = () => { anchor = null; };
    space.addEventListener('reset', reset);
    session.addEventListener('visibilitychange', () => { last = undefined; });
    panel = createXRPanel(gl,session,space,settings,controls,reset);
    let quality, layer, requestedScale;
    function changeLayer() {
      const next = allocate(session, gl, settings.quality);
      session.updateRenderState({baseLayer:next.layer, depthNear:.035, depthFar:150});
      quality = settings.quality;
      requestedScale = next.factor;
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
      if (layer !== session.renderState.baseLayer) {
        layer = session.renderState.baseLayer;
        scale = requestedScale;
        resolution = '';
        frames = elapsed = 0;
        last = undefined;
      }
      if (!layer) return;
      observation.tick();
      const showPanel = panel.update(now,xrFrame,pose,resolution);
      if (session.visibilityState === 'visible') {
        const dt = last != null && now > last ? now-last : 0;
        if (dt) { frames++; elapsed += dt; }
        const delta = adjustFromSticks(session.inputSources || [], Math.min(dt,100)/1000, observation, stick, panel.open);
        if (delta) {
          anchor = turnAnchor(anchor, pose.transform.position, delta);
          yaw = (yaw + delta) % (2*Math.PI);
          turn = viewRotation(yaw,0);
        }
      }
      last = now;
      gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
      for (const xrView of pose.views) {
        const viewport = layer.getViewport(xrView);
        if (!viewport) continue;
        if (!resolution) resolution = viewport.width + ' × ' + viewport.height;
        draw(cameraForEye(xrView, viewport, anchor, settings.posture, turn), now/1000, settings, observation.sky);
        if (showPanel) panel.draw(xrView);
      }
      if (settings.quality !== quality) {
        try { changeLayer(); }
        catch {
          settings.quality = quality;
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
