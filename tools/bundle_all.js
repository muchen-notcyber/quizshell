#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--check')) {
  console.error('Usage: node tools/bundle_all.js [--check]');
  process.exit(1);
}

const root = path.resolve(__dirname, '..');
for (const script of ['bundle_app.js', 'bundle_ui_refine.js', 'bundle_parts.js']) {
  const result = spawnSync(process.execPath, [path.join(__dirname, script), ...args], {
    cwd: root,
    stdio: 'inherit'
  });
  if (result.status !== 0) {
    console.error(`Bundle gate failed: ${script}${args.length ? ' --check' : ''}`, result.error?.message || '');
    process.exit(result.status ?? 1);
  }
}
