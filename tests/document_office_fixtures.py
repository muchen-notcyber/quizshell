"""Generate tiny synthetic OOXML cases without Office or third-party libraries."""
from pathlib import Path
from xml.sax.saxutils import escape
from zipfile import ZipFile, ZIP_DEFLATED

out = Path(__file__).resolve().parents[1] / "build_temp/document-audit"
out.mkdir(parents=True, exist_ok=True)
ns = "http://schemas.openxmlformats.org/"
rel = ns + "officeDocument/2006/relationships"
pkg = ns + "package/2006/relationships"
word = ns + "wordprocessingml/2006/main"
ss = ns + "spreadsheetml/2006/main"


def fixture(name, parts):
    doc = name.endswith("docx")
    entry = "word/document.xml" if doc else "xl/workbook.xml"
    mime = "wordprocessingml.document" if doc else "spreadsheetml.sheet"
    types = f'<Types xmlns="{ns}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
    for part, kind in [(entry, mime + ".main"), ("xl/worksheets/sheet1.xml", "spreadsheetml.worksheet"), ("xl/sharedStrings.xml", "spreadsheetml.sharedStrings")]:
        if part in parts:
            types += f'<Override PartName="/{part}" ContentType="application/vnd.openxmlformats-officedocument.{kind}+xml"/>'
    with ZipFile(out / name, "w", ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", types + "</Types>")
        z.writestr("_rels/.rels", f'<Relationships xmlns="{pkg}"><Relationship Id="rId1" Type="{rel}/officeDocument" Target="{entry}"/></Relationships>')
        for k, v in parts.items():
            z.writestr(k, v)


lines = ["# 速度", "009. x < 3 m/s", "题型：单选", "B. 3.00", "A. 4", "答案：B", "解析：λ²"]
body = "".join(f"<w:p><w:r><w:t>{escape(s)}</w:t></w:r></w:p>" for s in lines)
parts = {"word/document.xml": f'<w:document xmlns:w="{word}"><w:body>{body}</w:body></w:document>'}
fixture("paragraph.docx", parts)
fixture("image.docx", {**parts, "word/media/synthetic.png": b"blocked"})
fixture("macro.docx", {**parts, "word/vbaProject.bin": b"blocked"})
rows = ""
for i, values in [(1, ["题号", "题干", "B", "A", "答案", "题型", "解析"]), (7, ["003", "x, y\n第二行", "乙", "甲", "B", "单选", "a²"])]:
    rows += f'<row r="{i}">'
    for col, value in zip("ABCDEFG", values):
        cell = f't="inlineStr"><is><t>{value}</t></is>' if value != "003" else 't="s"><v>0</v>'
        rows += f'<c r="{col}{i}" {cell}</c>'
    rows += "</row>"
key = "xl/worksheets/sheet1.xml"
parts = {"xl/workbook.xml": f'<workbook xmlns="{ss}" xmlns:r="{rel}"><sheets><sheet name="物理" sheetId="1" r:id="rId1"/></sheets></workbook>',
         "xl/_rels/workbook.xml.rels": f'<Relationships xmlns="{pkg}"><Relationship Id="rId1" Type="{rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="{rel}/sharedStrings" Target="sharedStrings.xml"/></Relationships>',
         "xl/sharedStrings.xml": f'<sst xmlns="{ss}"><si><t>003</t></si></sst>',
         key: f'<worksheet xmlns="{ss}"><sheetData>{rows}</sheetData></worksheet>'}
fixture("sheet.xlsx", parts)
fixture("formula.xlsx", {**parts, key: parts[key].replace("<v>0", "<f>1+1</f><v>0")})
