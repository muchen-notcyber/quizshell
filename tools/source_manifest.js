#!/usr/bin/env node
'use strict';
// Deterministic source baseline, deliberately excluding credentials, user data,
// build products and speech-model binaries.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { synchronize } = require('./sync_version');
const ROOT = path.resolve(__dirname, '..');
execFileSync(process.execPath, [path.join(ROOT, 'tools/bundle_all.js'), '--check'], { cwd: ROOT, stdio: 'inherit' });
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const sources = new Set([
  'version.json', 'package.json', 'brand.config.json', 'index.html', 'style.css', 'ui_refine.css',
  'app.js', 'activation.js', 'security_crypto.js', 'shell_importer.js', 'shell_bootstrap.js',
  'bank_cleaner.js', 'bank_cloud.js', 'fsrs_engine.js', 'app_updater.js', 'vocab_enrich.js',
  'vocab_plus.js', 'recite_plus.js', 'ui_refine.js', 'sw.js', 'app.webmanifest',
  'dictionary.js', 'desktop_app.py', 'desktop_updater.py', 'desktop_bank_download.py', 'desktop_security.py', 'sherpa_desktop.py',
  'installer.py', 'build_apk.ps1', 'build_desktop_exe.py', 'build_installer_exe.py',
  'tools/sync_version.js', 'tools/source_manifest.js', 'tools/bundle_app.js', 'tools/bundle_ui_refine.js',
  'tools/bundle_parts.js', 'tools/bundle_all.js', 'tools/bundle_targets.json',
  'tools/prepare_android_tts.py', 'tools/web_assets.py',
  'android/app/build.gradle', 'android/app/src/main/AndroidManifest.xml'
]);
for (const optionalName of ['tools/build_apple_package.py']) {
  if (fs.existsSync(path.join(ROOT, optionalName))) sources.add(optionalName);
}
// 源码分片目录：JS 与 CSS 分片都是唯一可编辑的源码，产物只登记在上面
const SHARD_FOLDERS = ['src/app', 'src/ui_refine', 'src/shell_importer', 'src/style', 'src/ui_refine_style', 'src/vocab_plus', 'src/ai_ui'];
for (const folder of [...SHARD_FOLDERS, 'ai', 'desktop', 'android/app/src/main/java/com/quizshell/app']) {
  const shards = SHARD_FOLDERS.includes(folder);
  for (const name of fs.readdirSync(path.join(ROOT, folder))) {
    const ext = shards ? /\.(?:js|css)$/ : /\.(?:js|java|py)$/;
    if (ext.test(name) && name !== 'AssetKeyGen.java') sources.add(folder + '/' + name);
  }
}
const version = synchronize(ROOT, { check: true });
const files = {};
for (const name of [...sources].sort()) {
  const bytes = fs.readFileSync(path.join(ROOT, name));
  files[name] = { sha256: sha256(bytes), bytes: bytes.length };
}
const record = {
  format: 'quizshell-source-baseline-v1',
  versionName: version.versionName, versionCode: version.versionCode,
  sourceFingerprint: sha256(JSON.stringify(files)), files
};
const outIndex = process.argv.indexOf('--out');
const output = path.resolve(ROOT, outIndex < 0 ? 'build_temp/source-manifest.json' : process.argv[outIndex + 1]);
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, JSON.stringify(record, null, 2) + '\n');
console.log('源码基线: ' + record.sourceFingerprint + '\n' + output + '\n(' + Object.keys(files).length + ' 个源码与产物文件)');
