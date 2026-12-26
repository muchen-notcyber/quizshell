// tests/step5_android_and_desktop_bridge.test.js
// Step 5 Android 原生壳 / 离线语音 / 白牌构建 & 前端局域网代理/分片令牌专项回归测试
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

function readRoot(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}
/** 读取同一主题的全部源码分片（如 src/app/50_*.js），按合包顺序拼接。 */
function readRootShards(dir, prefix) {
  return fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.startsWith(prefix)).sort()
    .map((f) => readRoot(dir + '/' + f)).join('\n');
}

test('1. Android P0-1: 白牌自定义包名替换不破坏 MainActivity.java 语法且通过 javac 编译', () => {
  const mainAct = readRoot('android/app/src/main/java/com/quizshell/app/MainActivity.java');
  const buildPs1 = readRoot('build_apk.ps1');

  assert.ok(mainAct.includes('/* __EXTRA_ALLOWED_PACKAGE__ */'), 'MainActivity 必须预留白名单注入锚点');
  assert.ok(mainAct.includes('FORCE_TABLET_EDITION'), 'MainActivity 必须支持 FORCE_TABLET_EDITION 白牌平板标记');
  assert.strictEqual(
    buildPs1.includes('$maText.Replace(\'"com.quizshell.tablet"\''),
    false,
    'build_apk.ps1 严禁继续全局替换 "com.quizshell.tablet"'
  );

  // 模拟 build_apk.ps1 白牌自定义包名 + 平板替换并在 D 盘临时目录执行真实 javac 编译
  const buildTempRoot = path.join(ROOT, 'build_temp');
  fs.mkdirSync(buildTempRoot, { recursive: true });
  const stageDir = fs.mkdtempSync(path.join(buildTempRoot, 'step5_javac_'));
  try {
    const javaDir = path.join(stageDir, 'java');
    const objDir = path.join(stageDir, 'obj');
    fs.mkdirSync(objDir, { recursive: true });
    fs.cpSync(path.join(ROOT, 'android/app/src/main/java'), javaDir, { recursive: true });

    const maPath = path.join(javaDir, 'com/quizshell/app/MainActivity.java');
    let maText = fs.readFileSync(maPath, 'utf8');
    maText = maText
      .replace('/* __EXTRA_ALLOWED_PACKAGE__ */', ', "com.example.custombrand"')
      .replace('FORCE_TABLET_EDITION = false;', 'FORCE_TABLET_EDITION = true;');
    fs.writeFileSync(maPath, maText, 'utf8');

    // 验证第 425+ 行平板判定未受破坏
    assert.ok(maText.includes('if (FORCE_TABLET_EDITION || "com.quizshell.tablet".equals(getPackageName()))'));

    const javac = 'D:\\AndroidEnv\\jdk-17.0.2\\bin\\javac.exe';
    const platformJar = 'D:\\AndroidEnv\\sdk\\platforms\\android-34\\android.jar';
    if (fs.existsSync(javac) && fs.existsSync(platformJar)) {
      const sherpaJar = path.join(ROOT, 'android/libs/sherpa-onnx/classes.jar');
      const kotlinJar = path.join(ROOT, 'android/libs/sherpa-onnx/kotlin-stdlib.jar');
      const cp = `${platformJar};${sherpaJar};${kotlinJar}`;
      const files = fs.readdirSync(path.join(javaDir, 'com/quizshell/app'))
        .filter((f) => f.endsWith('.java'))
        .sort()
        .map((f) => path.join(javaDir, 'com/quizshell/app', f));
      const res = spawnSync(javac, ['-encoding', 'UTF-8', '-cp', cp, '-d', objDir, ...files], {
        cwd: ROOT,
        encoding: 'utf8'
      });
      assert.strictEqual(res.status, 0, '白牌替换后的 Java 源码必须 100% 编译通过:\n' + (res.stderr || ''));
    }
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
});

test('2. Android P1/P2 静态契约：PendingImportEntry、SAF "wt"、Manifest configChanges、Sherpa、build_apk.ps1 解耦', () => {
  const mainAct = readRoot('android/app/src/main/java/com/quizshell/app/MainActivity.java');
  const allJava = fs.readdirSync(path.join(ROOT, 'android/app/src/main/java/com/quizshell/app'))
    .filter((f) => f.endsWith('.java'))
    .sort()
    .map((f) => readRoot('android/app/src/main/java/com/quizshell/app/' + f))
    .join('\n');
  const sherpa = readRoot('android/app/src/main/java/com/quizshell/app/SherpaTtsManager.java');
  const fp = readRoot('android/app/src/main/java/com/quizshell/app/ShellFileProvider.java');
  const manifest = readRoot('android/app/src/main/AndroidManifest.xml');
  const buildPs1 = readRoot('build_apk.ps1');

  // P1-1: PendingImportEntry + 后台 openInputStream + RejectedExecutionException 防护
  assert.ok(allJava.includes('class PendingImportEntry'));
  assert.ok(allJava.includes('pendingImportChunk(int offset, int len, long token)'));
  assert.ok(allJava.includes('consumePendingImport(long token)'));
  assert.ok(allJava.includes('catch (RejectedExecutionException'));
  // openInputStream 应在 importExecutor.execute 内部调用
  const hviBlock = mainAct.split('private void handleViewIntent(Intent intent)')[1].split('private String queryDisplayName')[0];
  assert.ok(hviBlock.indexOf('importExecutor.execute') < hviBlock.indexOf('openInputStream(dataUri)'));

  // P1-2: SAF "wt" 截断模式与后台线程保存
  assert.ok(mainAct.includes('openOutputStream(targetUri, "wt")'));
  assert.ok(mainAct.includes('saveExecutor.execute'));

  // P1-3: AndroidManifest configChanges 补全
  for (const attr of ['navigation', 'density', 'fontScale', 'layoutDirection']) {
    assert.ok(manifest.includes(attr), 'AndroidManifest configChanges 缺少: ' + attr);
  }

  // P1-4 ~ P1-6 & P2-2: SherpaTtsManager
  assert.ok(sherpa.includes('AudioTrack.STATE_INITIALIZED'));
  assert.ok(sherpa.includes('handleDeadOrErrorTrack'));
  assert.ok(sherpa.includes('tokens.txt.part'));
  assert.ok(sherpa.includes('t.length() > 0'));
  assert.ok(sherpa.includes('synchronized (fileLock)'));
  assert.ok(sherpa.includes('!isVoiceInstalled(vi)'));
  assert.ok(sherpa.includes('loadingTarget == null'));
  assert.ok(sherpa.includes('new JSONObject()'));
  assert.ok(sherpa.includes('WeakReference<WebView>'));
  assert.ok(sherpa.includes('getApplicationContext()'));

  // P2-1, P2-3, P2-4, P2-5
  assert.ok(allJava.includes('nativeTtsSeq.incrementAndGet()'));
  assert.ok(allJava.includes('if (valid.isEmpty()) return false;'));
  assert.ok(allJava.includes('if (captureOnly && takePhoto != null)'));
  assert.ok(allJava.includes('cleanupStaleCameraCache()'));
  assert.ok(allJava.includes('readOff != contentLength'));
  assert.ok(allJava.includes('too_many_attempts'));
  assert.ok(allJava.includes('lanSyncExecutor.execute'));
  assert.ok(allJava.includes('webView.removeJavascriptInterface("AndroidBridge")'));
  assert.ok(fp.includes('ParcelFileDescriptor.parseMode'));
  assert.ok(fp.includes('ParcelFileDescriptor.MODE_TRUNCATE'));

  // P1-7 & P1-8 & P2-5 in build_apk.ps1
  assert.ok(buildPs1.includes('assetsBrandPath'));
  assert.ok(buildPs1.includes('if ($TenantId -ne "")') && buildPs1.includes('if ($OfflineGate)'));
  assert.strictEqual(buildPs1.includes('[System.IO.File]::WriteAllText($manifestXml, $srcMText'), false, '不得原地覆写源 AndroidManifest.xml');
  // 并发构建隔离与排他锁回归断言（防止同时运行多个打包脚本删掉 gen/R.java）
  assert.ok(buildPs1.includes('apk_build_$PID'), 'build_apk.ps1 应使用按进程隔离的临时构建目录');
  assert.ok(buildPs1.includes('apk_build.lock') && buildPs1.includes('FileShare]::None') && buildPs1.includes('$buildLockStream.Dispose()'), 'build_apk.ps1 应使用排他文件锁串行化并发打包并在 finally 释放');
  assert.ok(buildPs1.includes('$genPkgDir'), 'build_apk.ps1 应在调用 aapt 前预建 R.java 目标包目录');
});

test('3. 前端局域网代理适配 (https://app.quizshell.local) 与 ACTION_VIEW token 透传', async () => {
  // 3a. 50_* 备份与同步分片通过 __SecurityEngine.lanHttpRequest 代理 http:// 局域网请求
  const cloudSyncSrc = readRootShards('src/app', '50_');
  assert.ok(cloudSyncSrc.includes('lanHttpRequest'), '50_* 备份与同步分片应调用 lanHttpRequest 绕过混合内容拦截');

  // 3b. bank_cloud.js 在 https 下走 lanHttpRequest 探测清单和下载 .bank
  const bankCloudSrc = readRoot('bank_cloud.js');
  const proxyCalls = [];
  const noop = () => {};
  const makeEl = () => ({
    style: {}, className: '', textContent: '', value: '', disabled: false, innerHTML: '',
    classList: { add: noop, remove: noop, toggle: noop },
    addEventListener: noop, querySelector: () => makeEl(), appendChild: noop
  });
  const lsStore = new Map();
  const ctx = {
    window: null,
    document: { readyState: 'complete', getElementById: () => makeEl(), createElement: () => makeEl(), addEventListener: noop },
    location: { protocol: 'https:', hostname: 'app.quizshell.local' },
    localStorage: {
      getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
      setItem: (k, v) => lsStore.set(k, String(v))
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    AbortController,
    TextDecoder,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    fetch: async () => { throw new Error('HTTPS 页面不得直连 HTTP fetch'); },
    __SecurityEngine: {
      lanServerHint: () => JSON.stringify({ ip: '192.168.1.20' }),
      lanHttpRequest: async (method, url, _h, _b, _t, binary) => {
        proxyCalls.push({ method, url, binary });
        if (url.endsWith('/manifest.json')) {
          return { ok: true, status: 200, text: JSON.stringify({ banks: [{ name: '代理测试库', file: 'test.bank', count: 1 }] }) };
        }
        return { ok: false, status: 404, error: 'not_found' };
      }
    }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(bankCloudSrc, ctx);
  ctx.BankCloud.setUrl('http://192.168.1.20:8777/manifest.json');
  await ctx.BankCloud.loadManifest(true);
  assert.ok(proxyCalls.some(c => c.url === 'http://192.168.1.20:8777/manifest.json'), 'HTTPS 虚拟域名下加载局域网清单必须走原生代理');

  // 3c. shell_importer.js notifyViewFile 透传 meta.token
  const impSrc = readRoot('shell_importer.js');
  assert.ok(impSrc.includes('bridge.pendingImportChunk(off, chunk, importToken)'));
  assert.ok(impSrc.includes('bridge.consumePendingImport(meta.token)'));
});

test('4. Windows 原生壳/Sherpa/安装构建 Step 5 Python 单元测试全部通过', () => {
  const res = spawnSync('python', ['-B', 'tests/test_step5_windows_native_and_installer.py'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30000
  });
  assert.strictEqual(res.status, 0, 'Step 5 Python 测试失败:\n' + (res.stdout || '') + '\n' + (res.stderr || ''));
});
