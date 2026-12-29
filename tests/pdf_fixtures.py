"""Synthetic CID CJK text, page break, mixed content and scan fixtures."""
from pathlib import Path
from reportlab.pdfgen.canvas import Canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from PIL import Image

out = Path(__file__).resolve().parents[1] / 'build_temp/pdf-audit'
out.mkdir(exist_ok=True, parents=True)
Image.new('RGB',(100,100),'blue').save(out / 'manual.png')
pdfmetrics.registerFont(UnicodeCIDFont('STSong-Light'))
for kind in ('text', 'columns', 'scan', 'mixed', 'locked', 'graphic', 'table', 'many'):
    c = Canvas(str(out / (kind+'.pdf')), encrypt='demo' if kind == 'locked' else None)
    for i, rows in enumerate([['章节：航海', '007. 海速？', 'B. 乙'], ['A. 甲', '答案：B', '解析：速度', '8. 次题', 'A. 对', 'B. 错', '答案：A']]):
        c.setFont('STSong-Light', 14)
        if kind == 'scan' or (kind == 'mixed' and i):
            c.drawInlineImage(Image.new('RGB',(100,100),'red'),20,40)
        else:
            for j, line in reversed(list(enumerate(rows))):
                c.drawString(40,740-24*j,line)
            if kind == 'graphic':
                c.drawInlineImage(Image.new('RGB',(20,20),'green'),30,400)
                c.drawString(40,600,'x = y + 2')
                c.line(50,350,200,400)
            if kind == 'table':
                c.grid([40,240,440],[420,440,460])
                c.drawString(41,425,'左')
                c.drawString(241,425,'右')
            if kind == 'columns':
                c.drawString(360,740,'另一栏')
            c.linkURL('https://example.invalid/pdf',(40,40,190,70))
        c.showPage()
    if kind == 'many':
        for _ in range(499):
            c.showPage()
    c.save()
