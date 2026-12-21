"""Build a hosting archive and a portable local development archive."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import json
import re

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "public"


def package(name, base, files):
    path = ROOT / name
    with ZipFile(path, "w", compression=ZIP_DEFLATED, compresslevel=8) as out:
        for file in sorted(files):
            if file.is_file() and "__pycache__" not in file.parts:
                out.write(file, file.relative_to(base).as_posix())
    with ZipFile(path) as out:
        assert out.testzip() is None
        for entry in out.namelist():
            assert out.read(entry) == (base / entry).read_bytes(), entry
        print(f"{name}   {len(out.namelist())} files   {path.stat().st_size:,} bytes")


if __name__ == "__main__":
    web_files = list(PUBLIC.rglob("*"))
    version = json.loads((ROOT / "package.json").read_text(encoding="utf8"))["version"]
    worker = (PUBLIC / "sw.js").read_text(encoding="utf8")
    assert f"'sky-{version}'" in worker
    assert f"sw.js?v={version}'" in (PUBLIC / "src/app.js").read_text(encoding="utf8")
    precached = re.findall(r"'\./([^']+)'", worker)
    assert set(precached) == {f.relative_to(PUBLIC).as_posix() for f in web_files
                              if f.is_file() and f.name != "sw.js"}
    package("StarrySky-Web.zip", PUBLIC, web_files)
    project = [*web_files, *(ROOT/"tools").glob("*.py"), *(ROOT/"tests").glob("*.mjs"),
               *ROOT.glob("*.cmd"), *ROOT.glob("*.mjs"), ROOT/"package.json", ROOT/"README.md"]
    package("StarrySky-Quest3.zip", ROOT, project)
