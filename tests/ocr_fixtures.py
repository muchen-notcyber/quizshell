from PIL import Image,ImageFont,ImageDraw,ImageFilter
from reportlab.pdfgen.canvas import Canvas
from pathlib import Path
out=Path(__file__).resolve().parents[1]/'build_temp/ocr-audit'
out.mkdir(exist_ok=True,parents=True)
def make(lines):
    img=Image.new('RGB',(1000,480),'white')
    d=ImageDraw.Draw(img)
    for i,s in enumerate(lines):
        d.text((50,30+90*i),s,font=ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',46),fill='black')
    return img
en=['1. Which color is the sky?', 'A. Blue','B. Green','Answer: A']
zh=['2. 中国的首都是哪里？','A. 北京','B. 上海','答案：A']
for ext in ['png','jpg','jpeg','webp']:
    make(en).save(out/('english.'+ext))
make(zh).save(out/'china.png')
make(zh).filter(ImageFilter.GaussianBlur(10)).save(out/'blur.png')
Image.new('RGB',(2100,2000)).save(out/'big.png')
for name in ['mixed','scan','empty']:
    c=Canvas(str(out/(name+'.pdf')),pagesize=(1000,480))
    if name=='mixed':
        c.drawString(40,400,en[0])
        c.drawString(40,350,en[1])
    else:
        c.drawImage(str(out/'english.png'),0,0)
    c.showPage()
    if name!='empty':
        c.drawInlineImage(make(en[2:] if name=='mixed' else zh),0,0)
    c.showPage()
    c.save()
for pages in [11,25]:
    c=Canvas(str(out/f'scan{pages}.pdf'),pagesize=(1000,480))
    for i in range(pages):
        c.drawImage(str(out/'english.png'),0,0)
        c.showPage()
    c.save()
gray=make(en).convert('L')
gray.save(out/'mono.tif')
gray.save(out/'many.tiff',save_all=True,append_images=[gray])
gray.resize((750,360)).convert('RGB').save(out/'rgb.tiff')
make(en[:-1]).save(out/'missing.png')
make(en).rotate(7,fillcolor='white').save(out/'tilt.png')
