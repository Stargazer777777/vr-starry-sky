// The long edge of a preview, or the combined width of the two XR views.
const widths = {'8k':8192, '4k':4096, '2k':2048};
export const defaultQuality = '4k';

export function previewRatio(quality, width, height, pixelRatio) {
  const limit = widths[quality];
  // Keep the screen's aspect ratio and cap the pixel count at a 16:9 frame.
  return Math.min(pixelRatio || 1, limit / Math.max(width,height),
    Math.sqrt(limit * limit * 9/16 / (width*height)));
}

export function layerRequests(quality, baseEyeWidth) {
  // WebXR exposes its recommended eye width only through an allocated layer.
  // Start at 1x (0.5x for 2K) and measure one real view before requesting 8K.
  const limit = baseEyeWidth ? widths[quality] : Math.min(widths[quality], widths[defaultQuality]);
  const baseWidth = baseEyeWidth ? 2*baseEyeWidth : widths[defaultQuality];
  return Object.entries(widths)
    .filter(([,width]) => width <= limit)
    .map(([tier,width]) => ({tier, factor:width/baseWidth}));
}
