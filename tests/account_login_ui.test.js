'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const read=p=>fs.readFileSync(path.resolve(__dirname,'..',p),'utf8');
test('account form keeps visible labels and existing authentication semantics',()=>{
  const html=read('index.html');const account=html.slice(html.indexOf('<details class="qs-account"'),html.indexOf('<!-- 三卡片同步总览入口 -->'));
  for(const id of ['qs-account-email','qs-account-password','qs-account-token']){
    assert.match(account,new RegExp('id="'+id+'"'));assert.match(account,new RegExp('<label[^>]*for="'+id+'"'));
  }
  assert.match(account,/name="email"[^>]*type="email"[^>]*required/);
  assert.match(account,/name="password"[^>]*type="password"[^>]*required[^>]*minlength="8"/);
  assert.match(account,/value="otp"[^>]*formnovalidate/);assert.match(account,/data-account-session/);
  assert.match(account,/role="status"[^>]*aria-live="polite"/);
});
test('account presentation has explicit state and scoped focus without changing RPC paths',()=>{
  const src=read('src/app/20_20_bind_sync_events.js');assert.ok((/data-account-session/).test(src));assert.ok((/account-focus/).test(src));assert.ok((/aria-busy/).test(src));assert.ok((/aria-invalid/).test(src));
  assert.ok((/\/auth\/v1\/token\?grant_type=password/).test(src));assert.ok((/\/auth\/v1\/verify/).test(src));assert.ok((/\/auth\/v1\/otp/).test(src));
  assert.match(read('src/ui_refine_style/110_sync_center_dual_style_tokens.css'),/qs-account-field/);
});
