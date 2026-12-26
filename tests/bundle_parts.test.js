// tests/bundle_parts.test.js
// 通用合包器回归（shell_importer.js / style.css / ui_refine.css 等由 src/ 分片拼接的产物）
// 覆盖：
// 1. 每个登记的产物都与 src/ 分片逐字节一致，产物名登记在离线缓存清单里
// 2. --check 能发现产物与分片不一致；--target 只处理一个产物；未登记的产物报错
// 3. 产物比全部分片都新且内容不同（疑似手改）时拒绝覆盖，--force 才放行
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const TOOL = path.join(ROOT, 'tools', 'bundle_parts.js');
const TARGETS = require('../tools/bundle_targets.json');
const run = (args, cwd = ROOT) => spawnSync(process.execPath, [TOOL, ...args], { cwd, encoding: 'utf8' });

/** 把分片与产物复制到临时工程根目录，供“不一致 / 手改”场景使用。 */
function copyShards(root) {
  fs.mkdirSync(path.join(root, 'tools'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'tools', 'bundle_targets.json'), path.join(root, 'tools', 'bundle_targets.json'));
  for (const t of TARGETS) {
    fs.mkdirSync(path.join(root, t.src), { recursive: true });
    for (const f of fs.readdirSync(path.join(ROOT, t.src))) {
      fs.copyFileSync(path.join(ROOT, t.src, f), path.join(root, t.src, f));
    }
    const dstOut = path.join(root, t.out);
    fs.mkdirSync(path.dirname(dstOut), { recursive: true });
    fs.copyFileSync(path.join(ROOT, t.out), dstOut);
  }
}

test('每个登记的产物都与 src/ 分片逐字节一致，且产物名在离线缓存清单内', () => {
  assert.ok(TARGETS.length > 0, 'bundle_targets.json 不应为空');
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  const block = /const PRECACHE_ASSETS\s*=\s*\[(.*?)\];/s.exec(sw);
  assert.ok(block, 'sw.js 应有 PRECACHE_ASSETS');
  for (const t of TARGETS) {
    assert.match(t.src, /^src\/[a-z_]+$/, t.out + ' 的分片目录应位于 src/ 下');
    assert.match(t.out, /^(?:ai\/)?[a-z_]+\.(js|css)$/, t.out + ' 应是根目录或 ai/ 下的 js/css 产物');
    assert.ok(block[1].includes("'./" + t.out + "'"), t.out + ' 应登记在 sw.js 的 PRECACHE_ASSETS 里');
  }
  const r = run(['--check']);
  assert.equal(r.status, 0, r.stderr);
});

test('--check 能发现产物与分片不一致；--target 只处理一个产物；未登记的产物报错', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quizshell-parts-'));
  try {
    copyShards(root);
    const [first, second] = TARGETS;
    fs.appendFileSync(path.join(root, first.out), '\n/* drift */');
    assert.notEqual(run(['--check', '--root', root]).status, 0, '不一致时 --check 必须失败');
    assert.equal(run(['--check', '--root', root, '--target', second.out]).status, 0, '其他产物不受影响');
    assert.notEqual(run(['--check', '--root', root, '--target', 'not_registered.js']).status, 0, '未登记的产物必须报错');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('产物比全部分片都新且内容不同（疑似手改）时拒绝覆盖；--force 才放行；分片更新后可正常合包', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quizshell-parts-'));
  try {
    copyShards(root);
    const target = TARGETS[0];
    const out = path.join(root, target.out);
    const dir = path.join(root, target.src);
    const part = path.join(dir, fs.readdirSync(dir).sort()[0]);
    const past = new Date(Date.now() - 3600_000);
    for (const f of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, f), past, past);
    fs.utimesSync(out, past, past);
    fs.writeFileSync(out, fs.readFileSync(out, 'utf8') + '\n/* hand edit */');

    const blocked = run(['--root', root]);
    assert.notEqual(blocked.status, 0, '疑似手改的产物不能被默认覆盖');
    assert.match(blocked.stderr, /--force/);
    assert.ok(fs.readFileSync(out, 'utf8').endsWith('/* hand edit */'), '手改内容必须原样保留');

    assert.equal(run(['--root', root, '--force']).status, 0, '--force 应放行');
    assert.ok(!fs.readFileSync(out, 'utf8').includes('hand edit'));

    // 分片比产物新：说明产物只是落后，正常重建
    fs.writeFileSync(out, fs.readFileSync(out, 'utf8') + '\n/* hand edit again */');
    fs.appendFileSync(part, '\n');
    const rebuilt = run(['--root', root, '--target', target.out]);
    assert.equal(rebuilt.status, 0, rebuilt.stderr);
    assert.ok(!fs.readFileSync(out, 'utf8').includes('hand edit again'));
    assert.equal(run(['--check', '--root', root, '--target', target.out]).status, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
