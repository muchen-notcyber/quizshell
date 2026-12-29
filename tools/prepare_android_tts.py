"""Stage and verify the offline TTS resources required by the Android JNI engine."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import zipfile

ROOT = Path(__file__).resolve().parents[1]
CRITICAL_ESPEAK = ('phondata', 'phonindex', 'phontab', 'en_dict', 'lang/gmw/en')
KEEP_TOP_ESPEAK = frozenset({
    'en_dict', 'phondata', 'phondata-manifest', 'phonindex', 'phontab', 'intonations',
})


def espeak_source(model_dir):
    bundled = model_dir / 'espeak-ng-data'
    if bundled.is_dir():
        return bundled
    spec = importlib.util.find_spec('piper')
    if spec and spec.origin:
        return Path(spec.origin).parent / 'espeak-ng-data'
    raise ValueError('Missing espeak-ng-data; provide models/gaokao_female/espeak-ng-data or install piper-tts')


def prepare(source, destination, data_dir=None):
    source, destination = Path(source).resolve(), Path(destination).resolve()
    model = source / 'model.onnx'
    config = json.loads((source / 'model.onnx.json').read_text(encoding='utf-8'))
    if not model.is_file() or model.stat().st_size < 1_000_000:
        raise ValueError('Missing or incomplete built-in model.onnx')
    # A Piper export without Sherpa metadata can terminate the native engine.
    import onnxruntime as ort
    session = ort.InferenceSession(str(model), providers=['CPUExecutionProvider'])
    meta = session.get_modelmeta().custom_metadata_map
    if not (meta.get('model_type') == 'vits' and meta.get('comment') == 'piper'
            and meta.get('has_espeak') == '1' and meta.get('voice') == config['espeak']['voice']):
        raise ValueError('Built-in model is not a Sherpa-compatible Piper model')
    del session
    data_dir = Path(data_dir) if data_dir else espeak_source(source)
    for name in CRITICAL_ESPEAK:
        p = data_dir / name
        if not p.is_file() or not p.stat().st_size:
            raise ValueError('Incomplete espeak-ng-data: ' + name)
    destination.mkdir(parents=True, exist_ok=True)
    shutil.copy2(model, destination / 'model.onnx')
    dst_espeak = destination / 'espeak-ng-data'
    if dst_espeak.exists():
        shutil.rmtree(dst_espeak)
    dst_espeak.mkdir(parents=True, exist_ok=True)
    # 全部内置与按需下载音色均为美式英语 (en_US)，仅保留英文核心音素与词典（约 18.3MB -> 0.86MB）。
    for name in KEEP_TOP_ESPEAK:
        src_file = data_dir / name
        if src_file.is_file():
            shutil.copy2(src_file, dst_espeak / name)
    lang_dir = data_dir / 'lang'
    if lang_dir.is_dir():
        for src_file in lang_dir.rglob('*'):
            if src_file.is_file() and 'en' in src_file.name.lower():
                rel = src_file.relative_to(data_dir)
                dst_file = dst_espeak / rel
                dst_file.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src_file, dst_file)
    # Same symbol/id conversion used by the upstream Sherpa Piper exporter:
    # https://huggingface.co/csukuangfj/vits-piper-en_US-lessac-medium/blob/main/vits-piper-en_US.py
    tokens = ''.join(f'{symbol} {ids[0]}\n' for symbol, ids in config['phoneme_id_map'].items())
    (destination / 'tokens.txt').write_text(tokens, encoding='utf-8', newline='\n')
    files = {}
    for p in sorted(destination.rglob('*')):
        if p.is_file() and p.name != 'manifest.json':
            files[p.relative_to(destination).as_posix()] = {
                'size': p.stat().st_size, 'sha256': hashlib.sha256(p.read_bytes()).hexdigest()}
    manifest = {'format': 'quizshell-tts-assets-v1', 'files': files}
    (destination / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
    return manifest


def verify_apk(path):
    prefix = 'assets/models/gaokao_female/'
    with zipfile.ZipFile(path) as archive:
        manifest = json.loads(archive.read(prefix + 'manifest.json'))
        files = manifest['files']
        required = {'model.onnx', 'tokens.txt'} | {'espeak-ng-data/' + n for n in CRITICAL_ESPEAK}
        if not required.issubset(files):
            raise ValueError('APK is missing required TTS resource entries')
        for name, entry in files.items():
            data = archive.read(prefix + name)
            if len(data) != entry['size'] or hashlib.sha256(data).hexdigest() != entry['sha256']:
                raise ValueError('APK TTS asset hash mismatch: ' + name)
    return len(files)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, default=ROOT / 'models/gaokao_female')
    parser.add_argument('--destination', type=Path, default=ROOT / 'android/app/src/main/assets/models/gaokao_female')
    parser.add_argument('--verify-apk', type=Path, help='Validate the actual packaged resources after signing')
    args = parser.parse_args()
    if args.verify_apk:
        print(f'Verified APK TTS assets: {verify_apk(args.verify_apk)} files')
    else:
        result = prepare(args.source, args.destination)
        print(f"Verified Android TTS assets: {len(result['files'])} files, "
              f"{sum(f['size'] for f in result['files'].values()):,} bytes")
