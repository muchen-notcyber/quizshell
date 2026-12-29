"""Offline import fixtures. No user files."""
from pathlib import Path
from html import escape
from zipfile import ZipFile, ZIP_DEFLATED
from pptx import Presentation
from pptx.util import Inches

out=Path(__file__).resolve().parents[1]/'build_temp/format-audit'
out.mkdir(parents=True,exist_ok=True)
lines=['007. 速度 μm² & λ','B. 3.00','A. 4','答案：B','解析：x=1+2']
def write(name,s):
    (out/name).write_bytes(s.encode())
html='<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><title>题</title></head><body>'+''.join('<p>'+escape(s)+'</p>' for s in lines)+'</body></html>'
write('page.html',html)
write('alt.htm','<div>'+'<br>'.join(map(escape,lines))+'</div>')
write('bad.html',html+'<script>window.MARK=1</script>')
write('link.htm','<img src="https://example.invalid/p">'+html)
write('paper.aiken','007. 速度 μm² & λ\nB. 3.00\nA. 4\nANSWER: B\n\nUnnumbered?\nA) x\nB) y\nANSWER: A\n')
write('missing.aiken','Missing?\nA. yes\nB. no\n')
rtf=r'{\rtf1\ansi\ansicpg1252\uc1 '+r'\par '.join(''.join(c if ord(c)<128 else '\\u%d?'%(ord(c) if ord(c)<32768 else ord(c)-65536) for c in s) for s in lines)+'}'
write('text.rtf',rtf)
write('field.rtf',rtf[:-1]+r'{\field HYPERLINK https://example.invalid/}}')
def slide(name,extra=False):
    pres=Presentation()
    page=pres.slides.add_slide(pres.slide_layouts[6])
    page.shapes.add_textbox(Inches(1),Inches(1),Inches(6),Inches(4)).text='\n'.join(lines)
    if extra:
        page.shapes.add_textbox(0,0,1,1).text='答案：A'
    pres.save(out/name)
slide('slides.pptx')
slide('layout.pptx',True)
def od(name,body,doctype='',extra=None):
    kind='text' if name.endswith('odt') else 'spreadsheet'
    mime='application/vnd.oasis.opendocument.'+kind
    ns='urn:oasis:names:tc:opendocument:xmlns:'
    manifest=f'<manifest:manifest xmlns:manifest="{ns}manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="{mime}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>'
    with ZipFile(out/name,'w') as z:
        z.writestr('mimetype',mime)
        z.writestr('META-INF/manifest.xml',manifest,ZIP_DEFLATED)
        z.writestr('content.xml',doctype+f'<office:document-content xmlns:office="{ns}office:1.0" xmlns:table="{ns}table:1.0" xmlns:text="{ns}text:1.0" office:version="1.2"><office:body><office:{kind}>{body}</office:{kind}></office:body></office:document-content>',ZIP_DEFLATED)
        if extra:
            z.writestr(*extra,compress_type=ZIP_DEFLATED)
def p(s):
    return '<text:p>'+escape(s)+'</text:p>'
body=''.join(map(p,lines))
od('notes.odt',body)
od('entity.odt',body,'<!DOCTYPE x [<!ENTITY ext SYSTEM "https://example.invalid/">]>')
od('macro.odt',body,extra=('Basic/foo.xml','stub'))
od('limit.odt',body,extra=('padding',b'0'*(12*1024*1024)))
rows=[['题号','题干','B','A','答案','解析'],['007','速度 μm² & λ','3.00','4','B','x=1+2']]
sheet='<table:table table:name="试题">'+''.join('<table:table-row>'+''.join('<table:table-cell office:value-type="string">'+p(v)+'</table:table-cell>' for v in row)+'</table:table-row>' for row in rows)+'</table:table>'
od('book.ods',sheet)
od('calc.ods',sheet.replace('office:value-type','table:formula="of:=1+2" office:value-type'))

write('formula.html','<p>1. x<sup>2</sup> + y<sub>1</sub></p><p>A. 3</p><p>B. 4</p><p>Answer: A</p>')
write('gbk.rtf',r"{\rtf1\ansi\ansicpg936 1. \'cb\'d9\'b6\'c8\par B. 2\par A. 1\par Answer: B}")
for ext in ['doc','xls','ppt','wps','et']:
    write('old.'+ext,'conversion guidance only')
