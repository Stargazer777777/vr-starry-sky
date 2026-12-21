"""Rebuild the offline ES modules from the two pinned npm archives in .cache."""
from base64 import b64encode
from hashlib import sha512
from pathlib import Path
from tarfile import open as open_tar

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / "public" / "vendor"


def module(archive, integrity, filename):
    path = ROOT / ".cache" / archive
    if b64encode(sha512(path.read_bytes()).digest()).decode() != integrity:
        raise ValueError(f"Integrity mismatch for {archive}")
    with open_tar(path) as package:
        return package.extractfile("package/" + filename).read()


DEST.mkdir(exist_ok=True)
astronomy = module("astronomy-engine-2.1.19.tgz",
    "8yWKNf7UeNbH458h3sAJ6ZgAjE5jTXp/mNNRFoC20j2SHwZIjAQeEsBB2Q3uCFRaTCCJRv33K2XhkhZQMXoX6w==",
    "esm/astronomy.js")
(DEST / "astronomy.js").write_bytes(astronomy)

tz = module("tz-lookup-11.8.0.tgz",
    "RvTkAjjWAfgvoaHVXugwi9XOw4rwyrL8wuqox4PwRLW9FZwpmPhNUY31MgY7k5avK6sbD9S7i1/rUtM4A310/g==",
    "tz.js")
function, marker, _ = tz.partition(b'"undefined"!=typeof module')
assert function.startswith(b"function tzlookup(") and marker
(DEST / "tz.js").write_bytes(b"// @photostructure/tz-lookup 11.8.0 (CC0-1.0)\nexport default " + function + b"\n")
