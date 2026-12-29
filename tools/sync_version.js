#!/usr/bin/env node
'use strict';
// version.json is the single source for application versions. No build dependencies.
const fs = require('node:fs');
const path = require('node:path');

function validateVersion(meta) {
  if (!meta || !/^\d+\.\d+\.\d+$/.test(meta.versionName) || !Number.isSafeInteger(meta.versionCode) || meta.versionCode < 1) {
    throw new Error('版本必须为 x.y.z，versionCode 必须为正整数');
  }
  return meta;
}

function synchronize(root, { check = false, version } = {}) {
  const source = path.join(root, 'version.json');
  const meta = validateVersion(version || JSON.parse(fs.readFileSync(source, 'utf8')));
  const writes = new Map();
  const replace = (name, pattern, value) => {
    const full = path.join(root, name);
    const old = fs.readFileSync(full, 'utf8');
    if (!pattern.test(old)) throw new Error('缺少版本字段: ' + name);
    const next = old.replace(pattern, value);
    if (next !== old) writes.set(full, next);
  };
  const jsonField = (name, fields) => {
    const full = path.join(root, name);
    const old = fs.readFileSync(full, 'utf8');
    const obj = JSON.parse(old);
    if (Object.entries(fields).some(([key, value]) => obj[key] !== value)) {
      Object.assign(obj, fields);
      writes.set(full, JSON.stringify(obj, null, 2) + '\n');
    }
  };
  const vn = meta.versionName, vc = meta.versionCode;
  jsonField('version.json', meta);
  jsonField('package.json', { version: vn });
  jsonField('brand.config.json', { versionName: vn });
  if (fs.existsSync(path.join(root, 'tools/build_studio_config.json'))) {
    jsonField('tools/build_studio_config.json', { version_name: vn, version_code: vc });
  }
  for (const name of ['src/app/00_prelude_eventbus.js', 'app.js']) {
    replace(name, /const APP_VERSION = '[^']*';/, "const APP_VERSION = '" + vn + "';");
  }
  replace('sw.js', /const CACHE_NAME = 'quizshell-v[^']*';/, "const CACHE_NAME = 'quizshell-v" + vn + "';");
  replace('installer.py', /APP_VER = "[^"]*"/, 'APP_VER = "' + vn + '"');
  // Accumulate replacements for files with more than one field before writing.
  for (const [name, nameRe, codeRe, nameValue, codeValue] of [
    ['android/app/src/main/AndroidManifest.xml', /android:versionName="[^"]*"/, /android:versionCode="\d+"/, 'android:versionName="' + vn + '"', 'android:versionCode="' + vc + '"'],
    ['android/app/build.gradle', /\bversionName\s+"[^"]*"/, /\bversionCode\s+\d+/, 'versionName "' + vn + '"', 'versionCode ' + vc]
  ]) {
    const full = path.join(root, name), old = fs.readFileSync(full, 'utf8');
    if (!nameRe.test(old) || !codeRe.test(old)) throw new Error('缺少版本字段: ' + name);
    const next = old.replace(nameRe, nameValue).replace(codeRe, codeValue);
    if (next !== old) writes.set(full, next);
  }
  if (check && writes.size) throw new Error('版本不一致，请运行 npm run version:sync: ' + [...writes.keys()].map(f => path.relative(root, f)).join(', '));
  if (!check) {
    for (const [full, contents] of writes) {
      const tmp = full + '.' + process.pid + '.version.tmp';
      fs.writeFileSync(tmp, contents);
      fs.renameSync(tmp, full);
    }
  }
  return { ...meta, changed: writes.size };
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    const idx = args.indexOf('--set');
    const result = synchronize(path.resolve(__dirname, '..'), {
      check: args.includes('--check'),
      version: idx < 0 ? undefined : { versionName: args[idx + 1], versionCode: Number(args[idx + 2]) }
    });
    console.log('版本校验/同步通过: ' + result.versionName + ' (' + result.versionCode + '), 更新 ' + result.changed + ' 个文件');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { synchronize, validateVersion };
