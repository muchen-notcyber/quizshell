'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { synchronize } = require('../tools/sync_version');
const ROOT = path.resolve(__dirname, '..');
const files = ['version.json', 'package.json', 'brand.config.json', 'tools/build_studio_config.json', 'src/app/00_prelude_eventbus.js', 'app.js', 'sw.js', 'installer.py', 'android/app/src/main/AndroidManifest.xml', 'android/app/build.gradle'];

test('所有平台版本与中央元数据一致', () => {
  assert.equal(synchronize(ROOT, { check: true }).changed, 0);
});

test('发现版本漂移时拒绝构建；同步幂等；非法版本不会部分写入', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quizshell-version-'));
  try {
    for (const file of files) {
      const dest = path.join(root, file); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(path.join(ROOT, file), dest);
    }
    fs.writeFileSync(path.join(root, 'version.json'), JSON.stringify({ versionName: '1.2.3', versionCode: 123 }));
    const oldApp = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
    assert.throws(() => synchronize(root, { check: true }), /版本不一致/);
    assert.equal(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), oldApp, '只读检查不能修写源码');
    assert(synchronize(root).changed > 0);
    assert.equal(synchronize(root, { check: true }).changed, 0);
    assert.equal(synchronize(root).changed, 0);
    assert(fs.readFileSync(path.join(root, 'android/app/build.gradle'), 'utf8').includes('versionCode 123'));
    assert.throws(() => synchronize(root, { version: { versionName: 'bad-version', versionCode: 1 } }), /版本必须/);
    assert.equal(synchronize(root, { check: true }).changed, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
