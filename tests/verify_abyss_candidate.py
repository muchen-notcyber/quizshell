"""Verify the candidate with the native updater using isolated, minimal web assets."""
import hashlib
import json
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import desktop_updater as updater

OUT = ROOT / 'build_temp' / 'audit-20261204'
builtin = OUT / 'minimal-builtin-www'
storage = OUT / 'native-sandbox'
builtin.mkdir(exist_ok=True)
storage.mkdir(exist_ok=True)
for name in ('activation.js', 'security_crypto.js', 'brand.config.json', 'index.html', 'app.js'):
    shutil.copy2(ROOT / name, builtin / name)
# Simulate an older installed core; a same-version patch without forcePatch is
# correctly ignored by the resolver and cannot exercise an actual upgrade.
brand = json.loads((builtin / 'brand.config.json').read_text(encoding='utf-8'))
brand['versionName'] = '0.0.0'
(builtin / 'brand.config.json').write_text(json.dumps(brand), encoding='utf-8')
marker = storage / 'learning-record-sentinel.txt'
marker.write_text('preserve-progress', encoding='utf-8')
pubkey = json.loads((ROOT / 'tools' / 'update_signing.key.json').read_text(encoding='utf-8'))['publicKeyHex']
version = json.loads((ROOT / 'version.json').read_text(encoding='utf-8'))['versionName']
package = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / 'release' / f'刷题壳-热更新-v{version}.qsup'
result = updater.apply_qsup_file(str(package), str(builtin), str(storage), pubkey_hex=pubkey)
assert result.get('ok'), result
active = Path(updater.resolve_active_www_dir(str(builtin), str(storage))['wwwDir'])
assert active != builtin
for name in ('activation.js', 'security_crypto.js'):
    assert (active / name).read_bytes() == (builtin / name).read_bytes(), name
assert marker.read_text(encoding='utf-8') == 'preserve-progress'
shutil.copytree(active, OUT / 'candidate-www', dirs_exist_ok=True)
assert updater.confirm_update_healthy(str(storage)).get('ok')
assert updater.rollback_hot_update(str(storage)).get('ok')
assert marker.read_text(encoding='utf-8') == 'preserve-progress'
report = dict(signatureAndFileHashes=True, isolatedInstall=True, protectedFilesPreserved=True,
              learningDataPreserved=True, rollbackChecked=True,
              packageSha256=hashlib.sha256(package.read_bytes()).hexdigest())
(OUT / 'package-native-verification.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
print(json.dumps(report, indent=2))
