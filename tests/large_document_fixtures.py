"""Deterministic synthetic questions only."""
from pathlib import Path
from docx import Document
from openpyxl import Workbook
from reportlab.pdfgen.canvas import Canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
import csv
out=Path(__file__).resolve().parents[1]/'build_temp/large-document'
out.mkdir(exist_ok=True,parents=True)
doc=Document()
book=Workbook(write_only=True)
sheet=book.create_sheet('辅机')
pdfmetrics.registerFont(UnicodeCIDFont('STSong-Light'))
pdf=Canvas(str(out/'pump.pdf'),pageCompression=0)
with (out/'pump.txt').open('w',encoding='utf8') as text,(out/'pump.csv').open('w',encoding='utf8',newline='') as table:
    writer=csv.writer(table)
    header=['题号','题干','题型','B','A','D','C','答案','解析']
    sheet.append(header)
    writer.writerow(header)
    for i in range(1,2788):
        stem=f'辅机试验第{i}组，选择运行参数。'
        opts=['压力','温度','流量','转速']
        note='核对记录与单位。'*14
        row=[str(i),stem,'多选',*opts,'D,B',note]
        writer.writerow(row)
        sheet.append(row)
        lines=[f'{i}. {stem}','题型：多选',*[k+'. '+v for k,v in zip('BADC',opts)],'答案：D,B','解析：'+note]
        if (i-1)%7==0:
            pdf.setFont('STSong-Light',10)
        for j,line in enumerate(lines):
            print(line,file=text)
            doc.add_paragraph(line)
            pdf.drawString(35,800-13*((i-1)%7*8+j),line if j!=7 else '解析：核对记录与单位。')
        if i%7==0:
            pdf.showPage()
pdf.save()
doc.save(out/'pump.docx')
book.save(out/'pump.xlsx')
for f in out.glob('pump.*'):
    print(f.name,f.stat().st_size)
