"""Package only Chinese glyphs used by the interface (OFL fonts)."""
from pathlib import Path
from fontTools.ttLib import TTFont
from fontTools import subset
from fontTools.varLib.instancer import instantiateVariableFont

public = Path("public")
source = [public / "index.html", public / "data/constellations.js", *public.glob("src/*.js")]
all_text = "".join(p.read_text(encoding="utf8") for p in source)
notice = []
for name, content, weight, key in [
    ("NotoSerifSC", "星野当地天空春夏秋冬月夜河赤道白昼晴晨光初现落日余晖", 500, "title"),
    ("NotoSansSC", "".join(sorted(set(c for c in all_text if ord(c)>0x2fff))), 420, "text"),
]:
    font = TTFont("C:/Windows/Fonts/" + name + "-VF.ttf")
    notice.append(name+"\n"+font["name"].getDebugName(0))
    sub = subset.Subsetter()
    sub.populate(text=content)
    sub.subset(font)
    instantiateVariableFont(font, {"wght":weight}, inplace=True)
    for index in [1,3,4,6,16]:
        for record in font["name"].names:
            if record.nameID == index:
                record.string = ("Stargaze" + key).encode(record.getEncoding())
    font.flavor = "woff"
    path = public / "data" / (key+".woff")
    font.save(path)
    print(path, path.stat().st_size)
license_text = Path(".cache/OFL.txt").read_text().split("\n",1)[1]
(public/"data/OFL.txt").write_text("\n\n".join(notice)+"\n"+license_text, encoding="utf8")
