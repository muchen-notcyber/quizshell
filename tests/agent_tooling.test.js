'use strict';
// Agent 辅助工具的行为契约：tools/search.js（省 token 检索）、分片头注释、run_all_tests.js --quiet。
// 这些工具决定后续每次会话的读取成本，坏了不影响产品，所以单独钉住。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SHARD_TARGET = {
  'src/app': 'app.js',
  'src/ui_refine': 'ui_refine.js',
  'src/shell_importer': 'shell_importer.js',
  'src/style': 'style.css',
  'src/ui_refine_style': 'ui_refine.css',
  'src/vocab_plus': 'vocab_plus.js',
  'src/ai_ui': 'ai/ai_ui.js',
};
// 源码在 src/ 的合包产物，以及单行超长的数据文件
const NEVER_SEARCHED = [
  'app.js', 'ui_refine.js', 'shell_importer.js', 'style.css', 'ui_refine.css',
  'vocab_plus.js', 'ai/ai_ui.js',
  'dictionary.js', 'builtin_bank.js', 'builtin_banks_extra.js', 'vocab_enrich.js',
];
const RESULT_LINE = /^(\S+?):(\d+): (.*)$/;
// 工具把每行截到 200 字符再加「 …」
const CLIP_LIMIT = 202;

function runTool(name, ...args) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', name), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60000
  });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}

function shardFiles(dir) {
  return fs.readdirSync(path.join(ROOT, dir)).filter((f) => /^\d+_.*\.(js|css)$/.test(f)).sort();
}

function readLines(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8').split(/\r?\n/);
}

test('每个分片开头都有头注释：产物名与所在目录一致，样式表 010 的首行仍是 @layer 声明', () => {
  for (const [dir, target] of Object.entries(SHARD_TARGET)) {
    const files = shardFiles(dir);
    assert.ok(files.length > 0, dir + ' 下应有分片');
    for (const f of files) {
      const rel = dir + '/' + f;
      const lines = readLines(rel);
      // 两份样式表的首行是层序声明，测试要求合包产物首行就是它，所以这两个分片的头注释在第 2 行
      const layerFirst = f.endsWith('.css') && /^010_/.test(f);
      if (layerFirst) assert.ok(lines[0].startsWith('@layer base, components, layout, refine, utilities;'), rel + ' 首行应是 @layer 层序声明');
      const idx = layerFirst ? 1 : 0;
      const expected = (f.endsWith('.css') ? '/* ' : '// ') + '[分片→' + target + '] ';
      assert.ok(lines[idx].startsWith(expected),
        rel + ' 缺头注释，按其他分片的格式补一行，例如：' + expected + '这个分片负责什么｜只改分片；改完 npm run build:app');
      assert.ok(lines[idx].length > expected.length + 12, rel + ' 的头注释应写清负责什么');
    }
  }
});

test('默认搜索只返回手写源码：不含合包产物、超长数据文件与构建副本', () => {
  const { code, out } = runTool('search.js', 'bindEvents');
  assert.equal(code, 0, out);
  assert.match(out, /src\/app\/20_events_navigation\.js:\d+:/);
  const paths = out.split('\n').map((l) => l.match(RESULT_LINE)).filter(Boolean).map((m) => m[1]);
  assert.ok(paths.length > 0);
  for (const p of paths) {
    assert.ok(!NEVER_SEARCHED.includes(p), '不应搜索 ' + p);
    assert.ok(!/^(node_modules|build_temp|android|release)\//.test(p), '不应搜索 ' + p);
  }
});

test('显式按文件名过滤时才纳入数据文件', () => {
  // dictionary.js 单行 117 万字符：默认不搜，点名后才搜，且仍然截断
  const { out } = runTool('search.js', 'MARINE_DICT', 'dictionary.js', '--max', '1');
  const hits = out.split('\n').map((l) => l.match(RESULT_LINE)).filter(Boolean);
  assert.equal(hits.length, 1);
  assert.equal(hits[0][1], 'dictionary.js');
  assert.ok(hits[0][3].endsWith(' …') && hits[0][3].length <= CLIP_LIMIT);
});

test('超长行截断到 200 字符，结果条数受 --max 限制', () => {
  // import_worker 把整段 Worker 源码拼成一行字符串，其中 Sbox 一行超过 1300 字符
  const hits = runTool('search.js', 'var Sbox = new Uint8Array', 'src/shell_importer').out
    .split('\n').map((l) => l.match(RESULT_LINE)).filter(Boolean);
  assert.ok(hits.length > 0, '应命中内联 Worker 源码');
  assert.ok(hits.some((m) => m[3].endsWith(' …')), '超长行应以省略号结尾');
  for (const m of hits) assert.ok(m[3].length <= CLIP_LIMIT, '截断后仍有超长行: ' + m[3].length);

  const capped = runTool('search.js', 'function', 'src/app', '--max', '3').out;
  assert.equal(capped.split('\n').filter((l) => RESULT_LINE.test(l)).length, 3);
  assert.match(capped, /只显示前 3 条/);
});

test('关键字里的反斜杠按正则转义保留，路径过滤里的反斜杠才当分隔符', () => {
  // Windows 的路径分隔符也是反斜杠：关键字不能被当成路径改写
  const { out } = runTool('search.js', 'bindEvents\\(', 'src\\app');
  assert.ok(!out.includes('已按字面量搜索'), out);
  assert.match(out, /src\/app\/20_events_navigation\.js:\d+:\s+bindEvents\(\) \{/);
  const bad = runTool('search.js', 'bindEvents(').out;
  assert.ok(bad.includes('已按字面量搜索'), '非法正则应退回字面量搜索并提示');
});

test('--map 列出全部分片及其头注释描述，路径前缀只缩小范围', () => {
  const all = runTool('search.js', '--map');
  assert.equal(all.code, 0, all.err);
  let total = 0;
  for (const dir of Object.keys(SHARD_TARGET)) total += shardFiles(dir).length;
  const rows = all.out.split('\n').filter((l) => /^src\/\S+\.(js|css) \(\d+\)  /.test(l));
  assert.equal(rows.length, total);
  assert.ok(!all.out.includes('缺头注释'));

  const part = runTool('search.js', '--map', 'src/app/50_').out;
  assert.ok(part.split('\n').filter((l) => l.startsWith('src/app/50_')).length >= 6);
  assert.ok(!part.includes('src/style/'), '路径过滤后不应混入其他目录');
});

test('--outline 的行号能直接定位到方法，范围末行不留空行', () => {
  const rel = 'src/app/20_events_navigation.js';
  const { code, out } = runTool('search.js', '--outline', rel);
  assert.equal(code, 0, out);
  const lines = readLines(rel);
  const m = out.match(/^\s+L(\d+)(?:-(\d+))?\s+bindEvents\(\)$/m);
  assert.ok(m, '应列出 bindEvents()\n' + out);
  assert.match(lines[Number(m[1]) - 1], /^\s*bindEvents\(\)\s*\{\s*$/);
  assert.ok(m[2], '类方法应给出范围');
  assert.ok(Number(m[2]) > Number(m[1]) && lines[Number(m[2]) - 1].trim(), '范围末行应是方法体内的非空行');
});

test('run_all_tests.js --quiet 不逐条打印通过的文件，汇总仍在', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'run_all_tests.js'), '--filter', '__no_such_test_file__', '--quiet'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60000
  });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes('运行 tests/') && !r.stdout.includes('====='));
  assert.match(r.stdout, /汇总: 通过 0\/0 个文件，失败 0 个/);
});

test('合包门禁按顺序检查三个构建器，首个失败后立即停止', () => {
  const vm = require('node:vm');
  const scripts = [];
  const exit = Symbol('exit');
  assert.throws(() => vm.runInNewContext(readLines('tools/bundle_all.js').join('\n'), {
    __dirname: path.join(ROOT, 'tools'),
    console: { error() {} },
    process: { argv: ['node', 'bundle_all.js', '--check'], exit(code) { assert.equal(code, 7); throw exit; } },
    require(name) {
      if (name !== 'node:child_process') return require(name);
      return { spawnSync(_, [script, flag]) {
        assert.equal(flag, '--check');
        scripts.push(path.basename(script));
        return { status: scripts.length === 2 ? 7 : 0 };
      } };
    }
  }), error => error === exit);
  assert.deepEqual(scripts, ['bundle_app.js', 'bundle_ui_refine.js']);
});

test('Python 回归会在测试进程失败并删除台账目录后恢复台账', () => {
  const vm = require('node:vm');
  const os = require('node:os');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'quizshell-ledger-test-'));
  try {
    const ledgerDir = path.join(temp, 'logs', 'activation');
    const ledger = path.join(ledgerDir, 'offline_ledger.csv');
    const original = Buffer.from('synthetic,test-record\n');
    fs.mkdirSync(ledgerDir, { recursive: true });
    fs.writeFileSync(ledger, original);
    vm.runInNewContext(readLines('tools/run_py_tests.js').join('\n'), {
      __dirname: path.join(temp, 'tools'),
      console: { log() {} },
      process: { argv: [], env: {}, exit(code) { assert.equal(code, 1); } },
      require(name) {
        if (name !== 'child_process') return require(name);
        return { spawnSync() {
          fs.unlinkSync(ledger);
          fs.rmdirSync(ledgerDir);
          return { status: 1 };
        } };
      }
    });
    assert.deepEqual(fs.readFileSync(ledger), original);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
