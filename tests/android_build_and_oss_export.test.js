'use strict';
/**
 * Android 构建工程健壮性与纯净开源导出流水线回归测试。
 *
 * 覆盖内容：
 * 1. android/app/build.gradle 与 AndroidManifest.xml 的 minSdk 一致（均为 24）
 * 2. build_apk.ps1 通过 PowerShell AST 校验，且具备 JDK/SDK 自动探测与可选脚本兼容
 * 3. tools/export_opensource.py 导出的开源副本不含密钥/商业脚本/陈旧 .enc，且通过全套自检
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

function readText(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('Android build.gradle 与 AndroidManifest.xml 的 minSdk 一致为 24', () => {
  const gradle = readText('android/app/build.gradle');
  const manifest = readText('android/app/src/main/AndroidManifest.xml');

  const mGradle = gradle.match(/\bminSdk\s+(\d+)/);
  const mManifest = manifest.match(/android:minSdkVersion="(\d+)"/);

  assert.ok(mGradle, 'android/app/build.gradle 必须声明 minSdk');
  assert.ok(mManifest, 'AndroidManifest.xml 必须声明 android:minSdkVersion');
  assert.equal(mGradle[1], '24', 'build.gradle minSdk 应统一为 24');
  assert.equal(mManifest[1], '24', 'AndroidManifest.xml minSdkVersion 应为 24');
  assert.equal(mGradle[1], mManifest[1], 'Gradle 与清单 minSdk 必须保持一致');
});

test('build_apk.ps1 具备 JDK/SDK 自动探测、可选参数与脚本降级且 AST 无误', () => {
  const ps1Path = path.join(ROOT, 'build_apk.ps1');
  const ps1 = readText('build_apk.ps1');

  const astCheck = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `$t=$null;$e=$null;[System.Management.Automation.Language.Parser]::ParseFile('${ps1Path}',[ref]$t,[ref]$e)|Out-Null;if($e -and $e.Count -gt 0){throw $e[0].ToString()}`
    ],
    { cwd: ROOT, encoding: 'utf8' }
  );
  assert.equal(astCheck.status, 0, 'build_apk.ps1 PowerShell AST 校验失败:\n' + (astCheck.stderr || ''));

  // 新增可选参数
  for (const param of ['$JavaHome', '$AndroidSdk', '$BuildToolsVersion', '$PlatformApi', '$SkipOfflineTts', '$RequireOfflineTts']) {
    assert.ok(ps1.includes(param), `build_apk.ps1 缺少参数: ${param}`);
  }

  // 自动探测环境变量与函数
  for (const token of ['Resolve-JdkHome', 'Resolve-AndroidSdk', 'Resolve-BuildToolsDir', 'Resolve-PlatformJar', '$env:JAVA_HOME', '$env:ANDROID_HOME', '$env:ANDROID_SDK_ROOT']) {
    assert.ok(ps1.includes(token), `build_apk.ps1 缺少自动探测逻辑: ${token}`);
  }

  // 不应再直接写死唯一的 JDK / SDK 赋值
  assert.equal(ps1.includes('$env:JAVA_HOME = "D:\\AndroidEnv\\jdk-17.0.2"'), false, 'build_apk.ps1 不得硬编码唯一 JAVA_HOME');
  assert.equal(ps1.includes('$sdkDir = "D:\\AndroidEnv\\sdk"'), false, 'build_apk.ps1 不得硬编码唯一 sdkDir');

  // 可选工具脚本需存在性检查而非裸调
  assert.ok(ps1.includes('Test-Path $prepareTtsScript'), '应对 prepare_android_tts.py 做存在性检查');
  assert.ok(ps1.includes('Test-Path $publishScript'), '应对 publish_apk.py 做存在性检查');
  assert.ok(ps1.includes('Test-Path $sherpaClassesJar') && ps1.includes('Test-Path $kotlinStdlibJar'), '应对 Sherpa 编译依赖 JAR 做预检');
});

test('export_opensource.py 端到端导出纯净开源副本并通过内置自检', () => {
  const buildTempRoot = path.join(ROOT, 'build_temp');
  fs.mkdirSync(buildTempRoot, { recursive: true });
  const tmpOut = fs.mkdtempSync(path.join(buildTempRoot, 'oss_export_test_'));
  try {
    const proc = spawnSync('python', [path.join(ROOT, 'tools', 'export_opensource.py'), '--output', tmpOut], {
      cwd: ROOT,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      encoding: 'utf8',
      timeout: 180000
    });
    assert.equal(proc.status, 0, '开源导出或自检失败:\n' + (proc.stdout || '') + '\n' + (proc.stderr || ''));
    assert.match(proc.stdout, /SUCCESS: 纯净开源版导出与自检完成/);
    assert.match(proc.stdout, /oss_docs_clean: PASS/);
    assert.match(proc.stdout, /public_build_paths: PASS/);
    for (const rel of ['build_apk.ps1', 'build_desktop_exe.py', 'tools/build_apple_package.py',
      'tools/publish_apk.py', 'tools/source_manifest.js', 'shell_bootstrap.js']) {
      const source = fs.readFileSync(path.join(tmpOut, rel), 'utf8');
      assert.doesNotMatch(source, /@private-|@public |OfflineGate|BUILTIN_BANK|activation_offline|build_update_pack|encrypt_www|vmp_shield|ShellActivation\.gate/, rel);
    }
    assert.match(proc.stdout, /source_manifest: PASS/);
    assert.match(proc.stdout, /desktop_no_updater_fallback: PASS/);
    assert.match(proc.stdout, /windows_oss_build_dryrun: PASS/);

    const device = fs.readFileSync(path.join(tmpOut, 'activation.js'), 'utf8');
    assert.doesNotMatch(device, /runGateUI|deriveBankKeyV4|OFFLINE_PUBKEY_HEX|isGateEnabled|async gate/);
    assert.match(device, /ensureStableDeviceId/);
    assert.doesNotMatch(fs.readFileSync(path.join(tmpOut, 'index.html'), 'utf8'), /尘的题库/);
    assert.ok(!fs.existsSync(path.join(tmpOut, 'tests', 'commercial_activation.test.js')));

    // 关键开源保留文件
    for (const mustExist of [
      'build_apk.ps1',
      'build_desktop_exe.py',
      'build_installer_exe.py',
      'desktop_app.py',
      'desktop_updater.py',
      'desktop/updater_compat.py',
      'desktop_security.py',
      'tools/prepare_android_tts.py',
      'tools/publish_apk.py',
      'tools/sync_version.js',
      'docs/ARCHITECTURE_AND_CSS_REFACTOR_ROADMAP.md',
      'android/libs/sherpa-onnx/classes.jar',
      'android/libs/sherpa-onnx/kotlin-stdlib.jar',
      'brand.config.json',
      'version.json'
    ]) {
      assert.ok(fs.existsSync(path.join(tmpOut, mustExist)), `导出副本缺少关键文件: ${mustExist}`);
    }

    // 敏感密钥、商业工具与陈旧产物必须排除
    for (const mustNotExist of [
      'builtin_bank.js',
      'builtin_banks_extra.js',
      'manifest.json',
      'tools/compare_banks.py',
      'tools/project_inventory.py',
      'tools/gen_bank_manifest.js',
      'tools/activation_offline.js',
      'tools/activation_server.js',
      'tools/vmp_shield.js',
      'tools/encrypt_www.js',
      'tools/build_update_pack.py',
      'tools/build_studio_config.json',
      'tools/activation_offline.key.json',
      'tools/activation_ed25519.key.json',
      'tools/update_signing.key.json',
      'tools/tenants',
      'android/app/src/main/assets/www/app.js.enc',
      'logs/activation/offline_ledger.csv'
    ]) {
      assert.equal(fs.existsSync(path.join(tmpOut, mustNotExist)), false, `导出副本不应包含: ${mustNotExist}`);
    }

    // brand.config.json 与 README 已脱敏且 versionName 与 version.json 一致
    const versionObj = JSON.parse(fs.readFileSync(path.join(tmpOut, 'version.json'), 'utf8'));
    const brandObj = JSON.parse(fs.readFileSync(path.join(tmpOut, 'brand.config.json'), 'utf8'));
    const sampleBrandObj = JSON.parse(fs.readFileSync(path.join(tmpOut, 'brands', 'example_general.brand.json'), 'utf8'));
    const readmeText = fs.readFileSync(path.join(tmpOut, 'README.md'), 'utf8');
    assert.equal(brandObj.versionName, versionObj.versionName);
    assert.equal(brandObj.tenantId, '');
    assert.equal(brandObj.appName, '刷题壳');
    assert.equal(sampleBrandObj.tenantId, '');
    assert.equal(readmeText.includes('尘的题库'), false, '开源 README 不应残留商业品牌名');
    assert.equal(readmeText.includes('activation_offline'), false, '开源 README 不应残留闭源激活工具引用');
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

test('Android 11 系统 WebView 能解析启动分片并隐藏快捷键面板', () => {
  for (const dir of ['app', 'shell_importer', 'ui_refine']) {
    const folder = path.join(ROOT, 'src', dir);
    for (const name of fs.readdirSync(folder).filter(name => name.endsWith('.js'))) {
      const source = fs.readFileSync(path.join(folder, name), 'utf8');
      assert.doesNotMatch(source, /\|\|=|&&=|\?\?=/, name);
    }
  }
  const css = fs.readFileSync(path.join(ROOT, 'src/ui_refine_style/100_theme_stealth_assistant.css'), 'utf8');
  assert.ok(css.includes('#practice-keys[hidden]'));
  const build = fs.readFileSync(path.join(ROOT, 'build_apk.ps1'), 'utf8');
  assert.match(build, /\$wwwWhitelist[^\n]+legacy-webview\.css/);
});
