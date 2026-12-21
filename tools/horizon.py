"""Bake original distant relief from overlapping procedural height fields.

The mesh is parameterized as a cylinder, azimuth increases westward from
south and pixel y=384 lies on the observer's horizontal plane. No sky pixels
or stars are baked into the mountain asset.
"""
import math
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter, map_coordinates

W, H, BASE = 8192, 512, 384
rng = np.random.default_rng(320714)
x = np.arange(W)
a = (x/W - .5)*2*np.pi
sides = .5 - .5*np.cos(a*4+.63)


def noise(n):
    t = rng.normal(size=n).astype('f')
    return map_coordinates(t, [x*n/W], order=3, mode='grid-wrap')


def ridge(level, variation, width):
    profile = np.zeros(W)
    for k in range(10):
        # Irregular arêtes with sharp high points and sheltered saddles.
        v = noise(int(width * 1.95**k))
        profile += (.65*v - .35*np.abs(v)) * .617**k
    return level + variation*profile


def relief():
    rgba = np.zeros((H, W, 4), 'uint8')
    for k, (level, delta, rgb) in enumerate([
        (87, 100, [26, 40, 61]),
        (67, 74, [19, 33, 51]),
        (43, 57, [13, 25, 39]),
        (26, 38, [8, 18, 29]),
        (10, 18, [6, 14, 21]),
    ]):
        h = ridge(level + delta*sides, delta*.37, 31-4*k)
        h = np.maximum(h, level*.41)
        # Sample slopes down the mountainside. Warp the ridgelines with
        # depth so rock spurs branch instead of stretching straight down.
        ny = int(np.max(h)) + 6
        z = np.arange(ny)[:, None]
        variation = np.zeros((ny, W), 'f')
        for octave in range(7):
            density = 2**octave
            source = rng.normal(size=(3+density*2, 79*density)).astype('f')
            field = map_coordinates(source, np.broadcast_arrays(z/ny*(1+density*2), x/W*(79*density)),
                                    mode='grid-wrap', order=1)
            variation += (np.abs(field)-.6) * (.65**octave)
        drift = noise(47)*.52 + .58*np.sin(a*14)
        u = x + drift*z + variation*np.minimum(1, z/25)*24
        y = map_coordinates(h, [u], mode='grid-wrap', order=1) - z + variation*np.minimum(1,z/18)*15
        y = gaussian_filter(y, (.54,.63), mode=('nearest','wrap'))
        slope, face = np.gradient(y)
        normal = (.57*face-.34*slope+.45) / np.sqrt(1+face*face+slope*slope)
        sheen = np.maximum(0, y-104-k*35)/105
        light = (normal-.45)*(.093+.25*sheen) + np.minimum(1,z/86)*.24
        light += np.clip((sheen+normal*.47+variation*.26-1.19)*1.1, 0, .59)
        light += rng.normal(size=y.shape)*.022
        cols = ((1+light[...,None])*rgb).clip(1,110).astype('uint8')
        y = np.rint(BASE-y).astype(int)
        # Z-buffer visibility along every azimuth. Fill runs between samples.
        prev = np.full(W, BASE+1)
        for j in range(ny-1,-1,-1):
            row = y[j].clip(0, BASE+1)
            for i in range(max(0,(prev-row).max())):
                mask = row+i < prev
                rgba[row[mask]+i, x[mask], :3] = cols[j,mask]
                rgba[row[mask]+i, x[mask], 3] = 255
            prev = np.minimum(prev, row)
    rgba[BASE:, :, :] = (6, 12, 17, 255)
    return rgba


def pine(draw, x0, y0, h, rgb):
    # Branch tiers, with different wind exposure on each side.
    n = max(3, int(h*.47))
    width = h * rng.uniform(.10, .22)
    tilt = rng.normal()*.05*h
    outline = []
    for sign in [-1,1]:
        side = []
        for j in range(n):
            t = (j+.42)/n
            centre = x0 + tilt*(1-t)
            reach = width * t**.78 * rng.uniform(.54,1.21)
            y = y0-h+h*t
            side.extend([(centre+sign*reach*.39,y-.5),
                         (centre+sign*reach,y+rng.uniform(.03,.08)*h),
                         (centre+sign*reach*.75,y+1.2)])
        outline.extend(side if sign == -1 else side[::-1])
    outline.append((x0+tilt, y0-h))
    for shift in ([0, W] if x0 < width+8 else [0, -W] if x0>W-width-8 else [0]):
        draw.polygon([(round(i+shift),round(j)) for i,j in outline], fill=rgb)


def generate():
    image = Image.fromarray(relief())
    draw = ImageDraw.Draw(image)
    for k, (base, amp, color, count) in enumerate([
        (27, 44, (11,22,34), 3900),
        (12, 30, (6,15,25), 2600),
        (2, 18, (4,11,17), 1740),
    ]):
        heights = ridge(base + amp*sides, amp*.21, 15).clip(-6, 120)
        grove = np.maximum(0, .56 + .32*noise(51) + sides*.38)
        draw.polygon([(0,H)]+[(i,round(BASE-h)) for i,h in enumerate(heights)]+[(W,H)], fill=color)
        for i in rng.integers(0,W,count):
            size = (7+13*k) * rng.uniform(.48,1.75) * grove[i]**1.9
            if size < 2:
                continue
            root = BASE-heights[i] + .16*size + 1
            shade = rng.uniform(.83,1.13)
            pine(draw, i, root, size, tuple(round(c*shade) for c in color))
    out = Path("public/data/horizon.webp")
    image.save(out, lossless=True, method=6)
    print(out, out.stat().st_size)


if __name__ == '__main__':
    generate()
