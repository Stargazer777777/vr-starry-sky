"""Bake deterministic warm emission, cool emission and absorption for WebGL.

The fields are visual models, not survey photographs. Each tile spans three
catalogue radii either side of its centre, with a black border for mipmaps.
"""
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import map_coordinates


TILE = 256


def turbulence(rng):
    field = np.zeros((TILE, TILE))
    for scale in (4, 8, 16, 32, 64, 128, 256):
        grid = rng.standard_normal((scale + 4, scale + 4))
        coords = 1.5 + np.indices(field.shape) * (scale / TILE)
        field += map_coordinates(grid, coords, order=3) / scale**.53
    return (field - field.mean()) / field.std()


def gaussian(t):
    return np.exp(-t*t)


def model(key, kind):
    rng = np.random.default_rng(int.from_bytes(key.encode("ascii"), "big"))
    y, x = (np.indices((TILE, TILE)) + .5) * (6 / TILE) - 3
    broad, detail, dust = (turbulence(rng) for _ in range(3))
    # Warp the gas fronts together, then carve dark lanes through them.
    shell = kind == "PN"
    bend = .028 if shell else .095
    u, v = x + bend*broad, y + bend*detail
    r = np.hypot(u, v)
    gas = np.exp(.38*detail + .25*broad - .17*dust)
    knots = np.exp(.39*dust + .29*detail)
    absorption = np.zeros_like(x)

    def cloud(cx, cy, w, h):
        return gaussian((u-cx)/w) * gaussian((v-cy)/h)

    def rim(radius, width):
        return gaussian((r-radius)/width)

    warm = .42*cloud(0, 0, 1.08, .84) + .24*rim(.76, .18)
    cool = .45*cloud(.18, -.1, .55, .44)
    if key == "M42":
        wings = gaussian((v+.20-.58*np.abs(u)+.18*u*u)/.33) * gaussian(u/1.34)
        bay = gaussian((u-.22*v-.10)/.14) * gaussian((v+.43)/.39)
        core = cloud(.02, .08, .22, .21)
        warm = .51*wings + .25*rim(.99, .29) + .57*cloud(0, .24, .51, .36) + 1.4*core
        cool = .95*cloud(0, 0, .44, .43) + .28*wings + .29*cloud(-.27, -.7, .3, .25) + 2*core
        absorption = .84*bay
    elif key == "M8":
        warm = .78*cloud(-.48, .12, .60, .74) + .91*cloud(.43, -.12, .51, .59) + .17*rim(1, .34)
        cool = .67*cloud(.32, -.12, .31, .33) + .23*cloud(-.57, .24, .31, .4)
        absorption = .91*gaussian((u-.26*v-.12*np.sin(4*v))/.13)*gaussian(v/1.06)
    elif key == "M20":
        arms = np.cos(3*np.arctan2(v, u)+r)
        absorption = .92*gaussian((1-arms)/.12)*gaussian(r/.84)
        warm = .96*cloud(0, .12, .74, .71)
        cool = .73*cloud(.22, -.95, .51, .45) + .15*warm
    elif key in ("M27", "M76", "NGC6302"):
        warm = .67*gaussian((np.abs(v)-.64*np.abs(u))/.17)*gaussian(u/.89)
        cool = .81*gaussian(v/(.22+.50*np.abs(u)))*gaussian(u/.94) + .17*rim(.91, .16)
    elif shell or key in ("NGC2238", "NGC7635", "NGC6888", "NGC2359"):
        a = np.hypot(u, v*(1.23 if key in ("M57", "NGC3132") else 1))
        warm = .76*gaussian((a-.86)/.155) + .15*rim(1.16, .14)
        cool = .65*gaussian((a-.68)/.22) + .32*cloud(0, 0, .85, .83)
        if not shell:
            warm, cool = warm+.19*rim(1.2, .38), cool*.45
    elif key in ("NGC6960", "NGC6992", "NGC2736"):
        arc = v - .45*u*u + .28
        warm = .85*gaussian((arc+.15)/.092)*gaussian(u/1.18)
        cool = (.78*gaussian(arc/.083)+.31*gaussian((arc-.27)/.13))*gaussian(u/1.29)
    elif kind == "SNR":
        filaments = gaussian((detail-.47*broad)/.25)
        warm = (.45*rim(.87, .23) + .61*filaments)*gaussian(r/1.21)
        cool = .57*rim(.69, .27) + .28*gaussian(r/.8)
    elif kind == "RfN" or key == "NGC7023":
        warm, cool = .085*warm, .77*cloud(0, 0, .95, .91) + .21*rim(.88, .19)
        absorption = .62*gaussian((dust-.43)/.32)*gaussian(r/1.15)
    elif key == "B33":
        warm, cool = .58*cloud(0, -.28, 1.6, 1.18), .06*cool
        absorption = np.minimum(1, 2*cloud(.12, .51, .32, .84) +
                                2*cloud(-.13, -.23, .44, .22)+cloud(-.11, -.48, .13, .27))
    elif kind == "DrkN":
        warm, cool = 0, 0
        absorption = .95*cloud(0, 0, 1.04, .96)*knots
    else:
        for _ in range(6):
            cx, cy = rng.uniform(-.85, .85, 2)
            warm += .26*cloud(cx, cy, *rng.uniform(.12, .62, 2))
        absorption = .55*gaussian((dust-.47)/.29)*gaussian(r/1.1)

    # All channels go to zero at the edge. Store linear fields separately
    # so the renderer can attenuate the background independently of emission.
    edge = np.clip((2.75 - np.hypot(x, y)) * 1.45, 0, 1)
    absorption = np.clip(absorption, 0, 1)
    light = edge * (1 - absorption)
    return np.stack([-np.expm1(-light*warm*gas), -np.expm1(-light*cool*knots), edge*absorption], axis=2)


def build_fields(keys, catalog):
    assert len(keys) == 36
    tiles = np.zeros((6*TILE, 6*TILE, 3), dtype=np.uint8)
    for index, key in enumerate(keys):
        y, x = divmod(index, 6)
        fields = model(key, catalog[key]["Type"])
        tiles[y*TILE:(y+1)*TILE, x*TILE:(x+1)*TILE] = np.rint(np.clip(fields, 0, 1)*255)
    path = Path("public/data/nebulae.webp")
    Image.fromarray(tiles).save(path, lossless=True, method=5)
    print(f"{path}: {path.stat().st_size:,} bytes")
