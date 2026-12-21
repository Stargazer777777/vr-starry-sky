"""Build the HYG catalogue, constellation figures and NASA SVS background.

Run from the project root. See README for the input URLs and versions.
"""
from pathlib import Path
import csv
import hashlib
import math
import struct
import sys

import numpy as np

RAW = Path(".cache")
OUT = Path("public/data")
OUT.mkdir(exist_ok=True, parents=True)
sys.path.insert(0, str(RAW / "deps"))


def verified(filename, sha):
    path = RAW / filename
    with path.open("rb") as src:
        if hashlib.file_digest(src, "sha256").hexdigest() != sha:
            raise ValueError(f"Unexpected source contents: {path}")
    return path


def stars():
    from constellations import write_figures

    source = verified("hyg.csv", "d9f69fd86bbf90a4e4d52b4c5c53eacfa6dfc0bfdef85bfd94f095e0bebe4ebd")
    lines = verified("ConstellationLines.csv", "4a723a979c2fe9ea2984a7515b4caab85ff2160adebfe25ac9694e2a928a301d")
    catalog = []
    with source.open(encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f):
            mag = float(row["mag"])
            if row["id"] == "0" or mag > 9.0:
                continue
            bv = float(row["ci"] or 0.52)
            ra = float(row["rarad"])
            dec = float(row["decrad"])
            # Three signed direction cosines (J2000), V magnitude, B-V.
            # Rounding to 16 bits gives < 6 arcseconds of directional error.
            vector = (math.cos(ra)*math.cos(dec), math.sin(ra)*math.cos(dec), math.sin(dec))
            catalog.append((mag, bv, vector, int(row["hr"] or 0)))
    catalog.sort()
    write_figures(lines, OUT / "constellations.js", catalog)
    with (OUT / "hyg.bin").open("wb") as output:
        for mag, bv, vector, _ in catalog:
            output.write(struct.pack("<5h", *(round(x*32767) for x in vector),
                                     round(mag*1000), round(bv*1000)))
    print(f"HYG: {len(catalog)} sources")


def sky_luminance(raw):
    """Estimate diffuse flux without importing the catalogue's shot noise.

    Work on the source angular grid before any tone mapping. Preserve the
    central 33.75 degrees at source resolution. The two outer strips use
    6:1 binning in latitude, where the large smooth structures dominate.
    """
    from scipy.ndimage import gaussian_filter
    from PIL import Image
    from scipy.ndimage import map_coordinates

    def smooth(v, sigma):
        return gaussian_filter(v, sigma, mode=("nearest", "wrap"))

    def ramp(x, a, b):
        t = np.clip((x-a)/(b-a), 0., 1.)
        return t*t*(3.-2.*t)

    # Vertical overlap keeps the kernels from treating a tile edge as a
    # physical discontinuity. Horizontal convolution wraps at l = 180°.
    result = np.zeros((2304, 16384), dtype=np.uint8)
    for start, end, scale, dest in ((1024, 3328, 6, 0), (3328, 4864, 1, 384),
                                    (4864, 7168, 6, 1920)):
        pad = 352
        rgb = raw[start-pad:end+pad].astype(np.float32)
        y = rgb @ np.array([.24, .66, .10], np.float32)
        del rgb
        # Winsorise isolated, unresolved peaks relative to the local stellar
        # density. Bright foreground stars are drawn separately from HYG.
        pilot = smooth(y, 3.)
        y = np.minimum(y, .0017 + 2.35*pilot)
        fine = smooth(y, 1.28)
        mid = smooth(y, 3.5)
        del y, pilot
        # Local variance across the dust lanes guides the amount of detail
        # to retain. Suppress the variance floor from unresolved stars.
        mean = smooth(mid, 6.)
        var = np.maximum(0., smooth(mid*mid, 6.) - mean*mean)
        power = np.maximum(0., var - mean*.000026)
        support = power / (power + .00000058 + mid*.000058)
        # Recover contrast only on coherent filaments. The clamp prevents
        # ringing against the Galactic bulge and does not sharpen flat sky.
        detail = np.clip(mid-mean, -.36*mid, .36*mid)
        estimate = mean + (.33+.67*support)*(mid-mean) + .52*support*(fine-mid)
        estimate += .30*support*detail
        del detail
        del fine, var, mid, power, support
        # Low-frequency adaptation with continuous sampling, avoiding blocks
        # from the former nearest-neighbour expansion.
        broad = smooth(mean.reshape(len(mean)//8,8,2048,8).mean((1,3)), 9.)
        del mean
        xx = (np.arange(16384, dtype='f')+.5)/8-.5
        for j in range(0, end-start, 192):
            yy = (np.arange(192, dtype='f')+pad+j+.5)/8-.5
            local = estimate[pad+j:pad+j+192]
            background = map_coordinates(broad, np.broadcast_arrays(yy[:,None], xx[None,:]),
                                         order=1, mode="grid-wrap")
            energy = local * np.clip((local+.001)/(background+.001), .36, 2)**.62
            # Taper the faint off-plane flux smoothly into a clean night sky.
            value = np.arcsinh(np.maximum(energy-.00017, 0)*79) / 2.85
            value *= ramp(background, .00027, .00115)
            if scale > 1:
                value = value.reshape(-1, scale, 16384).mean(1)
            out = dest + j//scale
            result[out:out+len(value)] = np.rint(np.clip(value,0,1)*255).astype('uint8')
        del estimate
    path = OUT / 'milkyway-16k.png'
    Image.fromarray(result).save(path, compress_level=6)
    print(f"{path}: {path.stat().st_size:,} bytes")


def milky_way():
    import OpenEXR
    from scipy.ndimage import gaussian_filter
    from PIL import Image

    path = verified("milkyway_2020_16k_gal.exr", "ee023f03e99466b3829117c15a001269ba32a3fecb6012d0b2d41f201c955351")
    raw = OpenEXR.File(str(path)).channels()["RGB"].pixels
    sky_luminance(raw)
    if "--luminance-only" in sys.argv:
        return
    # Equal angular sampling in both directions, galactic latitudes ±67.5°.
    # Bin in *linear flux* before a perceptual transfer for 8-bit texture storage.
    flux = raw[1024:7168].reshape(3072, 2, 8192, 2, 3).mean((1, 3), dtype=np.float32)
    del raw
    mode = ("nearest", "wrap")
    y = flux @ np.array([0.24, 0.66, 0.10], np.float32)
    fine = gaussian_filter(y, 1.1, mode=mode)
    broad = gaussian_filter(y[::4, ::4], 9, mode=mode).repeat(4, 0).repeat(4, 1)
    energy = (0.46*y + 0.54*fine) * np.clip((fine+0.001)/(broad+0.001), .36, 2)**.57
    # Compress the range of resolved clumps without erasing the Great Rift.
    value = np.arcsinh(np.maximum(energy - .00018, 0) * 75) / 2.85
    warmth = gaussian_filter((flux[..., 0]-flux[..., 2])/(y + .001), 2.6, mode=mode)
    # Retain warm bulge / cool disc contrast under a night-adapted white balance.
    channels = (0.64 + 0.70*warmth, 0.86 + 0.18*warmth, 1.17 - 0.26*warmth)
    for index, tint in enumerate(channels):
        flux[..., index] = np.minimum(value * tint, 1)
    for key, data in (("8k", flux), ("4k", flux.reshape(1536, 2, 4096, 2, 3).mean((1, 3)))):
        dst = OUT / f"galaxy-{key}.webp"
        Image.fromarray(np.rint(data * 255).astype("uint8")).save(dst, quality=94, method=5)
        print(f"{dst}: {dst.stat().st_size:,} bytes")


if __name__ == "__main__":
    if "--galaxy-only" not in sys.argv and "--luminance-only" not in sys.argv:
        stars()
    if "--stars-only" not in sys.argv:
        milky_way()
