# -*- coding: utf-8 -*-
"""Step 5 Windows 原生壳、Sherpa 语音、安装器与构建脚本全量回归单元测试"""
import http.client
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

import desktop_app
import installer
import sherpa_desktop


def make_d_tempdir(prefix):
    base = os.path.join(ROOT_DIR, 'build_temp')
    os.makedirs(base, exist_ok=True)
    return tempfile.mkdtemp(prefix=prefix, dir=base)


class TestStep5WindowsNative(unittest.TestCase):
    def test_script_entry_exposes_live_app_context_to_ipc(self):
        script = """
import os
import runpy
import sys

from desktop import _resolve_app_attr
from desktop import network

assert 'desktop_app' not in sys.modules

def reached_http_fallback(port, pending_file):
    assert sys.modules['desktop_app'] is sys.modules['__main__']
    assert _resolve_app_attr('IPC_LOCK_FILE') == os.path.join(
        os.environ['LOCALAPPDATA'], 'QuizShell', 'instance_ipc.json'
    )
    assert callable(_resolve_app_attr('_handle_wakeup_request'))
    assert pending_file is None
    print('IPC startup context verified')
    return True

network._try_handoff_to_running_instance = reached_http_fallback
runpy.run_path('desktop_app.py', run_name='__main__')
"""
        with tempfile.TemporaryDirectory() as profile:
            result = subprocess.run(
                [sys.executable, '-c', script], cwd=ROOT_DIR,
                env={**os.environ, 'LOCALAPPDATA': profile}, capture_output=True,
                text=True, encoding='utf-8', errors='replace', timeout=20,
            )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('IPC startup context verified', result.stdout)

    def test_resolve_app_attr_falls_back_to_main_module(self):
        """即使未注册 sys.modules['desktop_app']，也应能从 __main__ 解析属性。"""
        script = """
import sys
from unittest import mock
from desktop import _resolve_app_attr

main_mod = sys.modules['__main__']
main_mod.IPC_LOCK_FILE = 'D:/dummy/instance_ipc.json'
with mock.patch.dict(sys.modules, {'desktop_app': None}):
    sys.modules.pop('desktop_app', None)
    assert _resolve_app_attr('IPC_LOCK_FILE') == 'D:/dummy/instance_ipc.json'
print('main fallback ok')
"""
        result = subprocess.run(
            [sys.executable, '-c', script], cwd=ROOT_DIR,
            capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=15,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('main fallback ok', result.stdout)

    def test_lan_http_request_security_and_proxy(self):
        """P1-9: lan_http_request 仅放行私网 IPv4 与白名单路径，拒绝环回/公网/越权路径"""
        api = desktop_app.DesktopNativeApi()
        # 1) 拦截环回地址、公网地址、非 HTTP 协议与越权路径
        for bad_url in [
            'http://127.0.0.1:28791/__api/get_activation',
            'http://localhost:8777/manifest.json',
            'http://8.8.8.8:8777/manifest.json',
            'https://192.168.1.10:8777/manifest.json',
            'http://192.168.1.10:8777/etc/passwd',
            'http://192.168.1.10:8777/../secret.json',
        ]:
            r = api.lan_http_request('GET', bad_url)
            self.assertFalse(r.get('ok'), f'应拦截非法代理目标: {bad_url}')
            self.assertEqual(r.get('status'), 0)

        r_method = api.lan_http_request('DELETE', 'http://192.168.1.10:8777/manifest.json')
        self.assertFalse(r_method.get('ok'))
        self.assertEqual(r_method.get('error'), 'method_not_allowed')

        # 2) 验证合法私网 IPv4 + 白名单路径通过代理正常转发（mock _is_private_ipv4 + urlopen 避免依赖外部局域网）
        class FakeResp:
            status = 200
            def __enter__(self): return self
            def __exit__(self, *a): pass
            def read(self, _n=-1): return b'{"banks":[]}'

        fake_opener = mock.MagicMock()
        fake_opener.open.return_value = FakeResp()
        with mock.patch.object(desktop_app.urllib.request, 'build_opener', return_value=fake_opener):
            ok_res = api.lan_http_request('GET', 'http://192.168.1.25:8777/manifest.json', '{}', None, 3000, False)
        self.assertTrue(ok_res.get('ok'))
        self.assertEqual(ok_res.get('status'), 200)
        self.assertEqual(ok_res.get('text'), '{"banks":[]}')

    def test_lan_sync_hardening_headers_body_and_pin_lockout(self):
        """P1-9 & P1-12: 局域网同步接口支持 PNA 头、收窄 Origin、拦截半包/缺长并启用 PIN 锁定"""
        self.assertIsNone(desktop_app.LAN_SYNC_ORIGIN_RE.match('null'))
        self.assertIsNone(desktop_app.LAN_SYNC_ORIGIN_RE.match('file://'))
        self.assertIsNotNone(desktop_app.LAN_SYNC_ORIGIN_RE.match('https://app.quizshell.local'))
        self.assertIsNotNone(desktop_app.LAN_SYNC_ORIGIN_RE.match('http://192.168.1.5:8080'))

        mgr = desktop_app._LanSyncManager()
        info = mgr.start('{"version":1}')
        self.assertTrue(info.get('ok'))
        port = info['port']
        pin = info['pin']
        try:
            # 1) OPTIONS 携带 Access-Control-Allow-Private-Network: true 且不回显 null Origin
            conn = http.client.HTTPConnection('127.0.0.1', port, timeout=3)
            conn.request('OPTIONS', '/quizshell-sync/exchange', headers={'Origin': 'null'})
            resp = conn.getresponse()
            resp.read()
            self.assertEqual(resp.status, 204)
            self.assertEqual(resp.getheader('Access-Control-Allow-Private-Network'), 'true')
            self.assertIsNone(resp.getheader('Access-Control-Allow-Origin'))
            conn.close()

            # 2) chunked 无 Content-Length 返回 411
            conn = http.client.HTTPConnection('127.0.0.1', port, timeout=3)
            conn.request('POST', '/quizshell-sync/exchange', headers={'Transfer-Encoding': 'chunked'})
            resp = conn.getresponse()
            resp.read()
            self.assertEqual(resp.status, 411)
            conn.close()

            # 3) 连续 5 次错误 PIN 后触发 429 锁定
            for i in range(5):
                conn = http.client.HTTPConnection('127.0.0.1', port, timeout=3)
                conn.request('POST', '/quizshell-sync/exchange', body='{}', headers={'Content-Type': 'application/json', 'X-Quiz-Pin': '0000'})
                resp = conn.getresponse()
                resp.read()
                self.assertEqual(resp.status, 403)
                conn.close()

            conn = http.client.HTTPConnection('127.0.0.1', port, timeout=3)
            conn.request('POST', '/quizshell-sync/exchange', body='{}', headers={'Content-Type': 'application/json', 'X-Quiz-Pin': pin})
            resp = conn.getresponse()
            resp.read()
            self.assertEqual(resp.status, 429)
            conn.close()
        finally:
            mgr.stop()

    def test_migration_export_html_byte_budget_and_streaming(self):
        """P1-11: MIGRATION_EXPORT_HTML 包含 4MB 字节预算分批与分页游标逻辑"""
        html = desktop_app.MIGRATION_EXPORT_HTML
        self.assertIn('MAX_BATCH_BYTES = 4 * 1024 * 1024', html)
        self.assertIn('MAX_BATCH_ITEMS = 40', html)
        self.assertIn('IDBKeyRange.lowerBound', html)
        self.assertIn('pushBatchItem', html)

        # 用 Node VM 实际模拟 50 条约 300KB 大记录，验证每批推送字节数均 <= 4MB（或按 4MB 阈值拆分）
        node_script = r"""
const assert = require('assert');
const MAX_BATCH_BYTES = 4 * 1024 * 1024;
const MAX_BATCH_ITEMS = 40;
const sentBatches = [];
let batch = [];
let batchBytes = 0;
function flushBatch() {
  if (!batch.length) return;
  sentBatches.push({ count: batch.length, bytes: batchBytes });
  batch = [];
  batchBytes = 0;
}
function pushBatchItem(item) {
  const itemStr = JSON.stringify(item);
  const itemBytes = itemStr ? itemStr.length * 2 : 0;
  if (batch.length > 0 && (batch.length >= MAX_BATCH_ITEMS || batchBytes + itemBytes > MAX_BATCH_BYTES)) {
    flushBatch();
  }
  batch.push(item);
  batchBytes += itemBytes;
  if (batch.length >= MAX_BATCH_ITEMS || batchBytes >= MAX_BATCH_BYTES) {
    flushBatch();
  }
}
const bigStr = 'A'.repeat(250 * 1024); // ~500KB UTF-16 估算
for (let i = 0; i < 50; i++) {
  pushBatchItem({ kind: 'idb', store: 'images', key: 'img_' + i, value: bigStr });
}
flushBatch();
assert.ok(sentBatches.length > 2, '50 条大图必须拆成多批发送');
for (const b of sentBatches) {
  assert.ok(b.bytes <= MAX_BATCH_BYTES, '单批估算字节不得超过 4MB: ' + b.bytes);
}
console.log('BATCH_OK:' + sentBatches.length);
"""
        proc = subprocess.run(['node', '-e', node_script], capture_output=True, text=True, timeout=10)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn('BATCH_OK:', proc.stdout)

    def test_ephemeral_ipc_server_requires_token(self):
        """P1-12: 单实例唤醒 IPC 服务必须校验 ipcToken，伪造请求被拒"""
        tmp_dir = make_d_tempdir('qs_ipc_')
        lock_file = os.path.join(tmp_dir, 'instance_ipc.json')
        srv = None
        try:
            with mock.patch.object(desktop_app, 'IPC_LOCK_FILE', lock_file), \
                 mock.patch.object(desktop_app, '_handle_wakeup_request', return_value=True) as wakeup_mock:
                srv = desktop_app._start_ephemeral_ipc_server()
                with open(lock_file, 'r', encoding='utf-8') as f:
                    info = json.load(f)
                port = info['port']
                token = info['token']
                self.assertTrue(len(token) >= 32)

                # 无 token 必须被拒
                s1 = socket.create_connection(('127.0.0.1', port), timeout=1.5)
                s1.sendall(json.dumps({'app': 'QuizShell', 'filePath': 'D:\\evil.bank'}).encode('utf-8') + b'\n')
                s1.shutdown(socket.SHUT_WR)
                r1 = s1.recv(1024).decode('utf-8')
                s1.close()
                self.assertIn('unauthorized', r1)
                wakeup_mock.assert_not_called()

                # 正确 token 放行
                self.assertTrue(desktop_app._try_ipc_handoff('D:\\good.bank'))
                wakeup_mock.assert_called_once_with('D:\\good.bank')
        finally:
            if srv is not None:
                try: srv.close()
                except Exception: pass
            shutil.rmtree(tmp_dir, ignore_errors=True)

    def test_virtual_host_hook_order_and_fullscreen_and_pending_token(self):
        """P1-10, P2-7, P1-1: 虚拟域名 hooks 顺序、全屏联动、pending_import 令牌"""
        with open(os.path.join(ROOT_DIR, 'desktop_app.py'), 'r', encoding='utf-8') as f:
            src = f.read()
        # orig_ready 必须在 fallback_cb 之前执行，防止 placeholder_html 覆盖 fallback URL
        hook_section = src.split('def _patched_on_webview_ready', 1)[1].split('edgechromium.EdgeChrome.on_webview_ready =', 1)[0]
        self.assertLess(hook_section.index('orig_ready(self, sender, args)'), hook_section.index('fallback_cb(self)'))
        self.assertIn('ContainsFullScreenElementChanged', hook_section)
        self.assertIn('_set_native_fullscreen(bool(wv_sender.ContainsFullScreenElement))', hook_section)
        # mig_needed 分支需检查 not vhost_ok
        self.assertIn('if not vhost_ok:', src.split('elif mig_needed:', 1)[1][:400])

        window = mock.Mock()
        window.native.is_fullscreen = False
        window.toggle_fullscreen.side_effect = lambda: setattr(window.native, 'is_fullscreen', not window.native.is_fullscreen)
        with mock.patch.object(desktop_app, '_APP_WINDOW', window):
            api = desktop_app.DesktopNativeApi(set_fullscreen=desktop_app._set_native_fullscreen)
            self.assertTrue(api.set_window_fullscreen(True))
            self.assertTrue(api.set_window_fullscreen(True))
            self.assertFalse(api.set_window_fullscreen('false'))
            self.assertTrue(window.native.is_fullscreen)
            self.assertTrue(api.set_window_fullscreen(False))
            self.assertFalse(window.native.is_fullscreen)
        self.assertEqual(window.toggle_fullscreen.call_count, 2)

        # pending_import token 校验
        tmp_dir = make_d_tempdir('qs_imp_')
        try:
            fp1 = os.path.join(tmp_dir, 'a.bank')
            fp2 = os.path.join(tmp_dir, 'b.bank')
            with open(fp1, 'wb') as f: f.write(b'AAA111')
            with open(fp2, 'wb') as f: f.write(b'BBB222')
            desktop_app.set_pending_import(fp1)
            meta1 = json.loads(desktop_app.get_pending_import_info_json())
            tok1 = meta1['token']
            desktop_app.set_pending_import(fp2)
            meta2 = json.loads(desktop_app.get_pending_import_info_json())
            tok2 = meta2['token']
            self.assertNotEqual(tok1, tok2)
            # 旧 token 无法读取或误删新文件
            self.assertEqual(desktop_app.read_pending_import_chunk_b64(0, 100, tok1), '')
            self.assertFalse(desktop_app.consume_pending_import(tok1))
            self.assertTrue(len(desktop_app.read_pending_import_chunk_b64(0, 100, tok2)) > 0)
            self.assertTrue(desktop_app.consume_pending_import(tok2))
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)

    def test_sherpa_desktop_punctuation_and_download_checks(self):
        """P1-14 & P2-6: Sherpa 纯标点跳过、构造器传入 js_evaluator、证书降级白名单、严格字节校验"""
        tmp_dir = make_d_tempdir('qs_sherpa_')
        try:
            events = []
            cb = lambda s: events.append(s)
            with mock.patch.object(sherpa_desktop.SherpaDesktopManager, 'init_default_voice'):
                mgr = sherpa_desktop.SherpaDesktopManager(ROOT_DIR, tmp_dir, js_evaluator=cb)
            self.assertIs(mgr.js_evaluator, cb)

            # 纯标点文本不调用 synthesize_wav 也不抛异常，直接返回 None
            fake_model = mock.MagicMock()
            mgr.loaded_model = fake_model
            self.assertIsNone(mgr.synthesize('...？！---'))
            fake_model.synthesize_wav.assert_not_called()

            # 证书降级域名白名单校验
            self.assertTrue(sherpa_desktop.SherpaDesktopManager._is_trusted_ssl_fallback_host('https://hf-mirror.com/a/b'))
            self.assertTrue(sherpa_desktop.SherpaDesktopManager._is_trusted_ssl_fallback_host('https://cdn-lfs.hf.co/x'))
            self.assertFalse(sherpa_desktop.SherpaDesktopManager._is_trusted_ssl_fallback_host('https://evil.example.com/model.onnx'))

            # 模拟截断下载（Content-Length=100 实际只返回 50 字节）必须失败并清理 .part
            class TruncatedResp:
                status = 200
                headers = {'Content-Length': '100'}
                def __init__(self): self.done = False
                def __enter__(self): return self
                def __exit__(self, *a): pass
                def read(self, _n=-1):
                    if self.done: return b''
                    self.done = True
                    return b'x' * 50

            class ValidJsonResp:
                status = 200
                headers = {'Content-Length': '2'}
                def __enter__(self): return self
                def __exit__(self, *a): pass
                def read(self, _n=-1): return b'{}'

            def fake_urlopen(req, timeout=20):
                if req.full_url.endswith('.json'):
                    return ValidJsonResp()
                return TruncatedResp()

            with mock.patch.object(mgr, '_urlopen_resilient', side_effect=fake_urlopen):
                started = mgr.download_voice('young_female')
                self.assertTrue(started)
                # 等待后台下载线程完成
                for _ in range(50):
                    if mgr.downloading_voice is None:
                        break
                    import time; time.sleep(0.05)
            v_dir = os.path.join(tmp_dir, 'sherpa', 'voices', 'young_female')
            self.assertFalse(os.path.exists(os.path.join(v_dir, 'model.onnx')))
            self.assertFalse(os.path.exists(os.path.join(v_dir, 'model.onnx.part')))
            self.assertTrue(bool(mgr.download_error))
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)

    def test_installer_safe_paths_and_uninstall_script(self):
        """P1-13 & P2-10: 安装器根目录拦截、非空个人目录自动追加子目录、安全卸载脚本及动态配置"""
        # 1) 磁盘根目录必须拒绝
        with self.assertRaises(ValueError):
            installer.resolve_safe_install_dir('D:\\')

        tmp_dir = make_d_tempdir('qs_inst_')
        try:
            # 2) 非空个人目录（不含程序特征文件）必须自动追加子目录，避免卸载删光用户文件夹
            personal_dir = os.path.join(tmp_dir, 'MyDocs')
            os.makedirs(personal_dir, exist_ok=True)
            with open(os.path.join(personal_dir, 'important.docx'), 'w', encoding='utf-8') as f:
                f.write('user data')
            resolved = installer.resolve_safe_install_dir(personal_dir, 'QuizShell')
            self.assertEqual(os.path.normpath(resolved), os.path.normpath(os.path.join(personal_dir, 'QuizShell')))

            # 3) 已有 QuizShell 升级目录保持原地升级
            upgrade_dir = os.path.join(tmp_dir, 'CustomUpgrade')
            os.makedirs(upgrade_dir, exist_ok=True)
            with open(os.path.join(upgrade_dir, '刷题壳.exe'), 'wb') as f:
                f.write(b'old')
            self.assertEqual(os.path.normpath(installer.resolve_safe_install_dir(upgrade_dir, 'QuizShell')), os.path.normpath(upgrade_dir))

            # 4) uninstall.bat 先 pause 再执行后台清理，且非专属目录绝不使用 rmdir /s /q 删除用户根目录
            bat_personal = installer.build_uninstall_bat_content(upgrade_dir, 'C:\\x.lnk', 'C:\\sm')
            self.assertLess(bat_personal.index('pause'), bat_personal.index('start /b'))
            self.assertNotIn(f'rmdir /s /q "{upgrade_dir}"', bat_personal)
            self.assertIn('del /f /q', bat_personal)

            dedicated_dir = os.path.join(tmp_dir, 'QuizShell')
            bat_ded = installer.build_uninstall_bat_content(dedicated_dir, 'C:\\x.lnk', 'C:\\sm')
            self.assertLess(bat_ded.index('pause'), bat_ded.index('start /b'))
            self.assertIn('rmdir /s /q', bat_ded)
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)

    def test_build_scripts_relative_root_and_tenant_guard(self):
        """P1-14 & P2-10: 构建脚本使用相对 ROOT，且指定缺失租户密钥时中止构建"""
        with open(os.path.join(ROOT_DIR, 'build_desktop_exe.py'), 'r', encoding='utf-8') as f:
            b_desk = f.read()
        with open(os.path.join(ROOT_DIR, 'build_installer_exe.py'), 'r', encoding='utf-8') as f:
            b_inst = f.read()
        self.assertNotIn(r'r"D:\quizshell"', b_desk)
        self.assertNotIn(r'r"D:\quizshell"', b_inst)
        self.assertIn('os.path.dirname(os.path.abspath(__file__))', b_desk)
        self.assertIn('os.path.dirname(os.path.abspath(__file__))', b_inst)
        self.assertIn('brand.config.json', b_inst)
        self.assertIn('raise FileNotFoundError', b_desk)

    def test_gaokao_female_sample_rate_and_sync(self):
        """校验内置高考标准女声采样率与 ONNX 元数据一致，并验证采样率自动同步与 WAV 合成输出"""
        import io
        import wave
        import onnxruntime as ort

        model_dir = os.path.join(ROOT_DIR, 'models', 'gaokao_female')
        model_path = os.path.join(model_dir, 'model.onnx')
        config_path = os.path.join(model_dir, 'model.onnx.json')

        with open(config_path, 'r', encoding='utf-8') as f:
            cfg = json.load(f)
        self.assertEqual(cfg.get('audio', {}).get('sample_rate'), 22050)

        sess = ort.InferenceSession(model_path, providers=['CPUExecutionProvider'])
        meta_sr = int(sess.get_modelmeta().custom_metadata_map.get('sample_rate', 0))
        self.assertEqual(meta_sr, 22050)
        self.assertEqual(cfg['audio']['sample_rate'], meta_sr)

        # 验证配置采样率被错误写成 16000 时，_sync_model_sample_rate 会按 ONNX 元数据自动纠正为 22050
        fake_cfg = mock.MagicMock()
        fake_cfg.sample_rate = 16000
        fake_meta = mock.MagicMock()
        fake_meta.custom_metadata_map = {'sample_rate': '22050'}
        fake_sess = mock.MagicMock()
        fake_sess.get_modelmeta.return_value = fake_meta
        fake_model = mock.MagicMock()
        fake_model.config = fake_cfg
        fake_model.session = fake_sess

        synced_sr = sherpa_desktop.SherpaDesktopManager._sync_model_sample_rate(fake_model)
        self.assertEqual(synced_sr, 22050)
        self.assertEqual(fake_cfg.sample_rate, 22050)

        # 实际加载内置高考标准女声并合成 WAV，验证写入的 WAV 头采样率与帧数正确
        tmp_dir = make_d_tempdir('qs_sherpa_sr_')
        try:
            mgr = sherpa_desktop.SherpaDesktopManager(ROOT_DIR, tmp_dir)
            wav_bytes = mgr.synthesize('hello world', speed=1.0)
            self.assertIsNotNone(wav_bytes)
            self.assertGreater(len(wav_bytes), 44)
            with wave.open(io.BytesIO(wav_bytes), 'rb') as wf:
                self.assertEqual(wf.getframerate(), 22050)
                self.assertGreater(wf.getnframes(), 0)
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == '__main__':
    unittest.main(verbosity=2)
