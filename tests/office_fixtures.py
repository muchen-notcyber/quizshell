"""Offline, synthetic OOXML documents from actual writers, read back independently."""
from pathlib import Path
from docx import Document
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls
from docx.shared import Inches
from PIL import Image, ImageDraw
import xlsxwriter
import openpyxl

out = Path(__file__).resolve().parents[1] / "build_temp/office-audit"
out.mkdir(exist_ok=True, parents=True)
png = out / "triangle.png"
im = Image.new("RGB", (160, 80), "white")
ImageDraw.Draw(im).polygon([(10, 70), (80, 10), (150, 70)], outline="navy", width=3)
im.save(png)
d = Document()
p = d.add_paragraph("速度 μm/s ≤ ", style="List Number")
p._p.append(parse_xml(f'<m:oMath {nsdecls("m")}><m:f><m:num><m:r><m:t>λ</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath>'))
p.add_run().add_picture(str(png), width=Inches(1))
for s in ["B. 3.00 m²", "A. 3.0 m", "答案：B"]:
    d.add_paragraph(s)
d.add_paragraph("次题", style="List Number")
for s in ["A. 甲", "B. 乙", "答案：A"]:
    d.add_paragraph(s)
t = d.add_table(rows=2, cols=5)
for row, values in zip(t.rows, [["题号", "题干", "B", "A", "答案"], ["003", "第一行\n第二行", "乙", "甲", "B"]]):
    for cell, s in zip(row.cells, values):
        cell.text = s
d.save(out / "mixed.docx")
assert Document(out / "mixed.docx").tables[0].cell(1, 1).text == "第一行\n第二行"

for kind in ["multi", "dup", "extra", "merge", "link", "missing", "calculated", "hidden"]:
    path = out / (kind + ".xlsx")
    with xlsxwriter.Workbook(str(path)) as w:
        s = w.add_worksheet("力学")
        bold = w.add_format({"bold": True})
        s.merge_range("A1:E1", "合成练习")
        s.write_row("A3", ["题号", "章节", "题干", "B", "A"])
        s.write_row("A4", ["007", "", "", "乙", "甲"])
        s.write_rich_string("C4", "μm² ≤ ", bold, "3.00", "\nλ")
        s.write_row("A5", ["008", "", "下式", "错", "对"])
        s.write_formula("E5", "=1+2", None, 999)
        s.merge_range("B4:B5", "量纲")
        s.insert_image("C5", str(png), {"x_scale": .25, "y_scale": .2})
        b = w.add_worksheet("电学")
        b.write_row("A1", ["题号", "题干", "A", "B"])
        b.write_row("A7", ["007" if kind == "dup" else "009", "电流", "μA", "mA"])
        if kind == "merge":
            b.merge_range("B7:C7", "歧义")
        if kind == "link":
            b.write_url("B7", "https://example.invalid/blocked")
        if kind == "hidden":
            b.hide()
        a = w.add_worksheet("答案表")
        a.write_row("A1", ["题号", "答案", "解析"])
        a.write_row("A2", ["008", "A", "算式"])
        a.write_row("A3", ["007", "B", "符号"])
        if kind != "missing":
            a.write_row("A4", ["009", "A"])
        if kind == "extra":
            a.write_row("A5", ["010", "B"])
        if kind == "calculated":
            a.write_formula("B4", "=1+2")
    book = openpyxl.load_workbook(path)
    assert book["力学"]["C4"].value == "μm² ≤ 3.00\nλ"
    assert book["力学"]["E5"].value == "=1+2"
    book.close()

# JPEG embed + OMML sSubSup/rad + lowerLetter parenthesized numbering
import zipfile
jpg = out / "diagram.jpg"
im2 = Image.new("RGB", (160, 80), "white")
ImageDraw.Draw(im2).rectangle([(15, 15), (145, 65)], outline="navy", width=3)
im2.save(jpg, format="JPEG", quality=90)

d_jm = Document()
p1 = d_jm.add_paragraph("函数 ")
p1._p.append(parse_xml(
    f'<m:oMath {nsdecls("m")}>'
    '<m:sSubSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sub><m:r><m:t>i</m:t></m:r></m:sub><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSubSup>'
    '<m:r><m:t>+</m:t></m:r>'
    '<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e><m:r><m:t>a+b</m:t></m:r></m:e></m:rad>'
    '<m:r><m:t>=</m:t></m:r>'
    '<m:rad><m:deg><m:r><m:t>3</m:t></m:r></m:deg><m:e><m:r><m:t>y</m:t></m:r></m:e></m:rad>'
    '</m:oMath>'
))
p1.add_run().add_picture(str(jpg), width=Inches(1))
p1._p.insert(0, parse_xml(f'<w:pPr {nsdecls("w")}><w:numPr><w:ilvl w:val="0"/><w:numId w:val="98"/></w:numPr></w:pPr>'))
p_sub = d_jm.add_paragraph("附注子项")
p_sub._p.insert(0, parse_xml(f'<w:pPr {nsdecls("w")}><w:numPr><w:ilvl w:val="0"/><w:numId w:val="99"/></w:numPr></w:pPr>'))
for s in ["A. 正确", "B. 错误", "答案：A"]:
    d_jm.add_paragraph(s)
d_jm.save(out / "jpeg_math.docx")

# Patch numbering.xml to add numId 98 (decimal (%1)) and numId 99 (lowerLetter (%1))
raw_jm = out / "jpeg_math.docx"
tmp_jm = out / "jpeg_math.tmp.docx"
with zipfile.ZipFile(raw_jm, "r") as zin, zipfile.ZipFile(tmp_jm, "w", zipfile.ZIP_DEFLATED) as zout:
    for item in zin.infolist():
        data = zin.read(item.filename)
        if item.filename == "word/numbering.xml":
            txt = data.decode("utf-8")
            add_abs = (
                '<w:abstractNum w:abstractNumId="98"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="(%1)"/></w:lvl></w:abstractNum>'
                '<w:abstractNum w:abstractNumId="99"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="(%1)"/></w:lvl></w:abstractNum>'
            )
            add_num = (
                '<w:num w:numId="98"><w:abstractNumId w:val="98"/></w:num>'
                '<w:num w:numId="99"><w:abstractNumId w:val="99"/></w:num>'
            )
            txt = txt.replace("</w:numbering>", add_abs + add_num + "</w:numbering>")
            data = txt.encode("utf-8")
        zout.writestr(item, data)
tmp_jm.replace(raw_jm)

# Corrupt JPEG docx
tmp_bad = out / "bad_jpeg.docx"
with zipfile.ZipFile(raw_jm, "r") as zin, zipfile.ZipFile(tmp_bad, "w", zipfile.ZIP_DEFLATED) as zout:
    for item in zin.infolist():
        data = zin.read(item.filename)
        if item.filename.startswith("word/media/") and item.filename.lower().endswith((".jpg", ".jpeg")):
            data = b"\xff\xd8\xff\xe0\x00\x05bad"
        zout.writestr(item, data)

# Oversized JPEG (>2048px) docx
huge_jpg = out / "huge.jpg"
Image.new("RGB", (2100, 64), "white").save(huge_jpg, format="JPEG", quality=80)
d_huge = Document()
p_h = d_huge.add_paragraph("1. 超大图片")
p_h.add_run().add_picture(str(huge_jpg), width=Inches(1))
for s in ["A. 甲", "B. 乙", "答案：A"]:
    d_huge.add_paragraph(s)
d_huge.save(out / "huge_jpeg.docx")
