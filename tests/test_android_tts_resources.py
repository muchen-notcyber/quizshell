import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from tools.prepare_android_tts import prepare, verify_apk, CRITICAL_ESPEAK


class AndroidTtsResourceTests(unittest.TestCase):
    def test_real_builtin_pack_has_matching_model_tokens_and_complete_phonemizer(self):
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / 'voice'
            result = prepare(ROOT / 'models/gaokao_female', dest)
            for name, entry in result['files'].items():
                data = (dest / name).read_bytes()
                self.assertEqual(len(data), entry['size'], name)
                self.assertEqual(hashlib.sha256(data).hexdigest(), entry['sha256'], name)
            for name in CRITICAL_ESPEAK:
                self.assertIn('espeak-ng-data/' + name, result['files'])
            self.assertNotIn('espeak-ng-data/ru_dict', result['files'])
            self.assertNotIn('espeak-ng-data/cmn_dict', result['files'])
            tokens = (dest / 'tokens.txt').read_text(encoding='utf-8')
            self.assertIn('  3\n', tokens, 'The space phoneme must retain its symbol and token id')
            self.assertEqual(len(tokens.splitlines()), 154)
            self.assertEqual(json.loads((dest / 'manifest.json').read_text(encoding='utf-8')), result)
            apk = Path(tmp) / 'complete.apk'
            with zipfile.ZipFile(apk, 'w') as z:
                for f in dest.rglob('*'):
                    if f.is_file():
                        z.write(f, 'assets/models/gaokao_female/' + f.relative_to(dest).as_posix())
            self.assertEqual(verify_apk(apk), len(result['files']))

    def test_missing_dictionary_aborts_before_publishing_a_pack(self):
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / 'output'
            with self.assertRaisesRegex(ValueError, 'Incomplete espeak-ng-data'):
                prepare(ROOT / 'models/gaokao_female', dest, Path(tmp) / 'missing-data')
            self.assertFalse(dest.exists())

    def test_truncated_model_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / 'source'
            source.mkdir()
            (source / 'model.onnx').write_bytes(b'broken')
            (source / 'model.onnx.json').write_text('{}')
            with self.assertRaisesRegex(ValueError, 'incomplete built-in model'):
                prepare(source, Path(tmp) / 'output')


if __name__ == '__main__':
    unittest.main()
