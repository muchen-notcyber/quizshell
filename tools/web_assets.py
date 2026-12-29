"""Shared packaging inputs. Keep the offline list in sw.js available without a network request."""
import argparse
import hashlib
import json
import re
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PROTECTED = ('activation.js', 'security_crypto.js', 'brand.config.json')
LAZY_PRECACHED = ('vocab_enrich.js',)
# ES modules run only in the PDF worker. Never inline as classic page scripts.
WORKER_MODULES = ('pdf_reader.js', 'pdf_core.js', 'pdf_worker.js', 'pdf_maps.js')


def web_assets(root=ROOT):
    sw = (root / 'sw.js').read_text(encoding='utf8')
    block = re.search(r'const PRECACHE_ASSETS\s*=\s*\[(.*?)\];', sw, re.S)
    if not block:
        raise ValueError('Missing PRECACHE_ASSETS in sw.js')
    entries = json.loads('[' + re.sub(r'^\s*//.*$', '', block[1], flags=re.M).replace("'", '"') + ']')
    if any(not item.startswith('./') for item in entries):
        raise ValueError('Use relative URLs in PRECACHE_ASSETS')
    cached = [item[2:] for item in entries if item != './']
    html = (root / 'index.html').read_text(encoding='utf8')
    scripts = re.findall(r'<script\b[^>]*\bsrc="([^"]+)"', html)
    styles = re.findall(r'<link rel="stylesheet" href="([^"]+)"', html)
    expected = scripts + list(LAZY_PRECACHED) + list(WORKER_MODULES) + styles + ['index.html', 'app.webmanifest', 'icon.png', 'brand.config.json']
    if sorted(cached) != sorted(expected) or not set(PROTECTED).issubset(cached):
        raise ValueError(f'index.html and sw.js differ: {sorted(set(expected)^set(cached))} (check duplicates)')
    # The dictionary is bundled but cached on first use. Only PWA packages need sw.js.
    native = cached + ['dictionary.js']
    for name in native:
        if not re.fullmatch(r'(?:ai/)?[a-z_0-9-]+\.(?:js|css)|(?:index\.html|app\.webmanifest|icon\.png|brand\.config\.json)', name):
            raise ValueError(f'Unexpected web asset: {name}')
        if not (root / name).is_file() or (root / name).resolve() != root.resolve() / name:
            raise ValueError(f'Missing or linked web asset: {name}')
    return dict(native=native, apple=native + ['sw.js'], scripts=['dictionary.js'] + list(LAZY_PRECACHED) + scripts,
                hot=[name for name in native if name not in PROTECTED])


def check_package(path, assets):
    kind, prefix = {'.apk': ('native', 'assets/www/'), '.zip': ('apple', ''),
                    '.qsup': ('hot', 'www/')}[path.suffix.lower()]
    with zipfile.ZipFile(path) as archive:
        files = [n[len(prefix):] for n in archive.namelist() if n.startswith(prefix) and not n.endswith('/')]
        if kind == 'apple':
            files = [n for n in files if n != '苹果用户离线使用指南.txt']
        if kind == 'native':
            files = [n.removesuffix('.enc') for n in files]
        if sorted(files) != sorted(assets[kind]):
            raise ValueError(f'{path.name}: {sorted(set(files)^set(assets[kind]))} (check duplicates)')
        if kind == 'hot':
            manifest = json.loads(archive.read('update_manifest.json'))
            if sorted(manifest['files']) != sorted(files):
                raise ValueError('Update manifest file list mismatch')
            for name in files:
                data = archive.read(prefix + name)
                meta = manifest['files'][name]
                if len(data) != meta['size'] or hashlib.sha256(data).hexdigest() != meta['sha256']:
                    raise ValueError(f'Corrupt update asset: {name}')
    return {'platform':kind, 'entries':len(files), 'bytes':path.stat().st_size}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('packages', nargs='*', type=Path)
    args = parser.parse_args()
    assets = web_assets()
    if args.packages:
        print(json.dumps({p.name:check_package(p,assets) for p in args.packages}, ensure_ascii=False, indent=2))
    else:
        print(json.dumps(assets))
