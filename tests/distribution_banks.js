'use strict';
// Local deployment audit. A missing distribution or stale entry is a hard failure.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const dir = path.join(root, '题库包');
const { banks } = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const available = new Set(fs.readdirSync(dir).filter(name => name.endsWith('.bank')));
const errors = [];
const seen = new Set();
assert.ok(banks.length, '清单为空');
for (const bank of banks) {
  const file = path.resolve(root, decodeURIComponent(bank.file));
  assert.equal(path.dirname(file), dir, '分发路径应指向题库包目录');
  const name = path.basename(file);
  if (seen.has(name)) errors.push('重复列出 ' + name);
  seen.add(name);
  if (!fs.existsSync(file)) errors.push('文件缺失 ' + name);
  else if (fs.statSync(file).size !== bank.size) errors.push('大小不符 ' + name);
  available.delete(name);
}
for (const name of available) errors.push('清单未列出 ' + name);
console.log('已检查 ' + banks.length + ' 条分发记录，发现 ' + errors.length + ' 项差异');
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
}
