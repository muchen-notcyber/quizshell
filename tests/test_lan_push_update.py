# -*- coding: utf-8 -*-
"""局域网推送更新、分平台过滤、UDP发现与多平台启动台全链路自动化测试"""
import http.client
import hashlib
import json
import os
import shutil
import socket
import sys
import tempfile
import time
import unittest
from pathlib import Path
from urllib.parse import quote
from unittest.mock import Mock, patch

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

import desktop_app  # noqa: E402
import desktop_updater  # noqa: E402
from tools import lan_bank_server as lbs  # noqa: E402
from tools import lan_push_launcher as lpl  # noqa: E402
from tools import build_update_pack  # noqa: E402


def make_d_tempdir(prefix):
    base = os.path.join(ROOT_DIR, 'build_temp')
    os.makedirs(base, exist_ok=True)
    return tempfile.mkdtemp(prefix=prefix, dir=base)


class TestLanPushUpdateSystem(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = make_d_tempdir('qs_lan_push_')
        self.bank_dir = os.path.join(self.tmp_dir, 'banks')
        self.rel_dir = os.path.join(self.tmp_dir, 'release')
        os.makedirs(self.bank_dir, exist_ok=True)
        os.makedirs(self.rel_dir, exist_ok=True)

        # 创建模拟多端产物
        with open(os.path.join(self.rel_dir, '刷题壳-热更新-v1.0.28.qsup'), 'wb') as f:
            f.write(b'PK\x03\x04QSUP_DATA')
        with open(os.path.join(self.rel_dir, '刷题壳-安装包.exe'), 'wb') as f:
            f.write(b'MZ_SETUP_EXE')
        with open(os.path.join(self.rel_dir, '刷题壳-激活版.exe'), 'wb') as f:
            f.write(b'MZ_PORTABLE_EXE')
        with open(os.path.join(self.rel_dir, '刷题壳-激活版.apk'), 'wb') as f:
            f.write(b'PK_ANDROID_APK')
        with open(os.path.join(self.rel_dir, '刷题壳平板版-激活版.apk'), 'wb') as f:
            f.write(b'PK_TABLET_APK')
        with open(os.path.join(self.rel_dir, '刷题壳-苹果激活版.html'), 'w', encoding='utf-8') as f:
            f.write('<html>apple</html>')
        with open(os.path.join(self.rel_dir, '刷题壳-苹果静态托管-激活版.zip'), 'wb') as f:
            f.write(b'PK_IOS_PWA')
        with open(os.path.join(self.rel_dir, 'update.json'), 'w', encoding='utf-8') as f:
            json.dump({
                'version': '1.0.28',
                'versionCode': 28,
                'releaseNotes': '1. 测试局域网多端推送\n2. 修复已知问题',
            }, f, ensure_ascii=False)

        self.srv = None

    def tearDown(self):
        if self.srv is not None:
            self.srv.stop()
            self.srv = None
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def _http(self, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.srv.port, timeout=5)
        conn.request(method, path, body=body, headers=headers or {})
        resp = conn.getresponse()
        data = resp.read()
        resp_headers = dict(resp.getheaders())
        conn.close()
        return resp.status, resp_headers, data

    def test_dynamic_manifest_filters_selected_platforms(self):
        """验证动态清单按勾选平台精准输出/过滤对应安装包字段"""
        st_all = lbs.LanPushState(enabled_platforms=['qsup', 'windows', 'android', 'android_tablet', 'ios'])
        m_all = lbs.build_dynamic_update_manifest(st_all, release_root=self.rel_dir)
        for key in ('hotPatch', 'windows', 'windowsPortable', 'android', 'androidTablet', 'ios', 'lanPush'):
            self.assertIn(key, m_all, f'全选模式应包含 {key}')
        self.assertIn('pwaUrl', m_all['ios'])

        st_win_ios = lbs.LanPushState(enabled_platforms=['windows', 'ios'], force_patch=True, release_notes='仅推 PC 与苹果')
        m_sub = lbs.build_dynamic_update_manifest(st_win_ios, release_root=self.rel_dir)
        self.assertTrue(m_sub['forcePatch'])
        self.assertEqual(m_sub['releaseNotes'], '仅推 PC 与苹果')
        self.assertIn('windows', m_sub)
        self.assertIn('windowsPortable', m_sub)
        self.assertIn('ios', m_sub)
        self.assertNotIn('hotPatch', m_sub)
        self.assertNotIn('android', m_sub)
        self.assertNotIn('androidTablet', m_sub)
        self.assertEqual(m_sub['lanPush']['enabledPlatforms'], ['windows', 'ios'])

    def test_manifest_uses_verified_versioned_artifacts_and_omits_stale_files(self):
        root = Path(self.rel_dir)
        archive = root / 'v1.0.29'
        archive.mkdir()
        phone = '刷题壳-激活版.apk'
        phone_data = b'current phone package'
        (archive / phone).write_bytes(phone_data)
        entry = {
            'version': '1.0.29', 'url': 'updates/' + quote(f'v1.0.29/{phone}'),
            'size': len(phone_data), 'sha256': hashlib.sha256(phone_data).hexdigest(),
        }
        manifest = {
            'version': '1.0.29', 'versionCode': 29, 'android': entry,
            'windows': {**entry, 'url': 'updates/QuizShell-Setup.exe'},
        }
        (root / 'update.json').write_text(json.dumps(manifest), encoding='utf-8')
        st = lbs.LanPushState(enabled_platforms=['android', 'windows'])
        self.srv = lbs.LanPushServer(port=0, push_state=st, bank_root=self.bank_dir, release_root=self.rel_dir)
        self.srv.start()
        status, _, body = self._http('GET', '/update.json')
        self.assertEqual(status, 200)
        dynamic = json.loads(body)
        self.assertEqual(dynamic['android'], entry)
        self.assertNotIn('windows', dynamic)
        self.assertNotIn('windowsPortable', dynamic)
        status, _, data = self._http('GET', '/' + entry['url'])
        self.assertEqual((status, data), (200, phone_data))

        with patch.object(build_update_pack, 'RELEASE_DIR', self.rel_dir):
            same_version = build_update_pack.collect_release_artifacts('1.0.29', 29, {})
            self.assertEqual(set(same_version), {'android'})
            self.assertEqual(build_update_pack.collect_release_artifacts('1.0.30', 30, {}), {})
            (root / 'new.exe').write_bytes(b'new setup')
            newly_built = build_update_pack.collect_release_artifacts('1.0.30', 30, {'windows': 'new.exe'})
            self.assertEqual(set(newly_built), {'windows'})

        # Replacing a file with same-sized different bytes must invalidate it.
        (archive / phone).write_bytes(b'x' * len(phone_data))
        self.assertNotIn('android', lbs.build_dynamic_update_manifest(st, release_root=self.rel_dir))

    def test_discovery_status_does_not_hash_installers(self):
        state = lbs.LanPushState(enabled_platforms=['windows'])
        with patch.object(lbs, '_cached_sha256', wraps=lbs._cached_sha256) as digest:
            status = state.snapshot_status(release_root=self.rel_dir)
            self.assertIn('windows', status['availablePlatforms'])
            digest.assert_not_called()
            manifest = lbs.build_dynamic_update_manifest(state, release_root=self.rel_dir)
            self.assertEqual(len(manifest['windows']['sha256']), 64)
            digest.assert_called()

    def test_desktop_discovery_stops_at_first_udp_reply(self):
        udp = Mock()
        invalid = json.dumps({'app': 'QuizShell', 'port': 'bad'}).encode()
        valid = json.dumps({'app': 'QuizShell', 'port': 8777, 'version': '1.0.30'}).encode()
        udp.recvfrom.side_effect = [(invalid, ('192.168.1.10', 8777)), (valid, ('192.168.1.20', 8777))]
        with patch.object(desktop_app, 'get_lan_ips', return_value=['192.168.1.3']), \
             patch.object(desktop_app.socket, 'socket', return_value=udp):
            result = desktop_app.discover_lan_update_servers()
        self.assertEqual(result[0]['manifestUrl'], 'http://192.168.1.20:8777/update.json')
        self.assertEqual(udp.recvfrom.call_count, 2)
        udp.close.assert_called_once()

    def test_server_update_routes_sse_push_and_udp_discover(self):
        """验证 /update 页面 UA 高亮、设备登记、主动推送 SSE 广播、热切配置与 UDP 自动发现"""
        st = lbs.LanPushState(enabled_platforms=['qsup', 'windows', 'ios'])
        self.srv = lbs.LanPushServer(
            port=0,
            push_state=st,
            bank_root=self.bank_dir,
            release_root=self.rel_dir,
            enable_udp=True,
            udp_port=0,
        )
        self.srv.start()

        # 1. /update 针对 iPhone User-Agent 正确渲染并高亮苹果端
        code, _hdrs, html_bytes = self._http(
            'GET',
            '/update',
            headers={'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'},
        )
        self.assertEqual(code, 200)
        html_txt = html_bytes.decode('utf-8')
        self.assertIn('苹果 iOS / iPad 专版', html_txt)
        self.assertIn('最适配当前设备', html_txt)
        self.assertNotIn('Android 平板激活版', html_txt)

        # 2. /qr 包含软件更新二维码卡片
        code_qr, _, qr_bytes = self._http('GET', '/qr')
        self.assertEqual(code_qr, 200)
        self.assertIn('/update', qr_bytes.decode('utf-8'))

        # 3. 客户端拉取 /api/update/status 自动登记设备并可在 /api/update/clients 查到
        code_st, _, st_bytes = self._http('GET', '/api/update/status?platform=android&version=1.0.21')
        self.assertEqual(code_st, 200)
        st_json = json.loads(st_bytes.decode('utf-8'))
        self.assertEqual(st_json['version'], '1.0.28')
        self.assertEqual(st_json['pushId'], 1)

        code_cl, _, cl_bytes = self._http('GET', '/api/update/clients')
        self.assertEqual(code_cl, 200)
        clients = json.loads(cl_bytes.decode('utf-8'))['clients']
        self.assertTrue(any(c['platform'] == 'android' and c['version'] == '1.0.21' for c in clients))

        # 4. 建立 SSE 流后触发 POST /api/update/push，验证立即收到 pushId=2 推送事件
        sse_conn = http.client.HTTPConnection('127.0.0.1', self.srv.port, timeout=5)
        sse_conn.request('GET', '/api/update/stream?platform=windows&version=1.0.22')
        sse_resp = sse_conn.getresponse()
        self.assertEqual(sse_resp.status, 200)
        # 读初始 status 事件
        init_chunk = sse_resp.fp.readline().decode('utf-8') + sse_resp.fp.readline().decode('utf-8')
        sse_resp.fp.readline()  # 空行
        self.assertIn('event: status', init_chunk)

        push_body = json.dumps({'message': '紧急修复热更新', 'forcePatch': True}, ensure_ascii=False).encode('utf-8')
        code_p, _, p_bytes = self._http(
            'POST',
            '/api/update/push',
            body=push_body,
            headers={'Content-Type': 'application/json', 'Content-Length': str(len(push_body))},
        )
        self.assertEqual(code_p, 200)
        pushed = json.loads(p_bytes.decode('utf-8'))
        self.assertEqual(pushed['pushId'], 2)
        self.assertTrue(pushed['forcePatch'])

        evt_line = sse_resp.fp.readline().decode('utf-8')
        data_line = sse_resp.fp.readline().decode('utf-8')
        sse_conn.close()
        self.assertIn('event: push', evt_line)
        self.assertIn('"pushId": 2', data_line)

        # 5. 热修改平台勾选配置，验证 /update.json 即时生效
        cfg_body = json.dumps({'enabledPlatforms': ['android_tablet']}).encode('utf-8')
        code_cfg, _, _ = self._http(
            'POST',
            '/api/update/config',
            body=cfg_body,
            headers={'Content-Type': 'application/json', 'Content-Length': str(len(cfg_body))},
        )
        self.assertEqual(code_cfg, 200)
        code_mj, _, mj_bytes = self._http('GET', '/update.json?platform=android_tablet&version=1.0.20')
        self.assertEqual(code_mj, 200)
        mj = json.loads(mj_bytes.decode('utf-8'))
        self.assertIn('androidTablet', mj)
        self.assertNotIn('windows', mj)
        self.assertNotIn('ios', mj)

        # 6. UDP 局域网发现信标应答校验
        udp_sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        udp_sock.settimeout(2.0)
        try:
            udp_sock.sendto(lbs.UDP_DISCOVER_MAGIC, ('127.0.0.1', self.srv.udp_port))
            raw_reply, _addr = udp_sock.recvfrom(4096)
            reply = json.loads(raw_reply.decode('utf-8'))
            self.assertEqual(reply['app'], 'QuizShell')
            self.assertEqual(reply['port'], self.srv.port)
            self.assertEqual(reply['pushId'], 2)
            self.assertEqual(reply['manifestPath'], '/update.json')
        finally:
            udp_sock.close()

    def test_desktop_lan_proxy_whitelist_and_updater_url_norm(self):
        """验证桌面端局域网代理白名单放行私网 /api/update/* 与 /update，并拒绝公网和回环"""
        ok1, _, _ = desktop_app._is_allowed_lan_proxy_url('http://192.168.1.8:8777/api/update/status?platform=windows')
        ok2, _, _ = desktop_app._is_allowed_lan_proxy_url('http://10.0.0.5:8777/update')
        bad_pub, _, _ = desktop_app._is_allowed_lan_proxy_url('http://example.com/api/update/status')
        bad_loop, _, _ = desktop_app._is_allowed_lan_proxy_url('http://127.0.0.1:8777/api/update/status')
        self.assertTrue(ok1)
        self.assertTrue(ok2)
        self.assertFalse(bad_pub)
        self.assertFalse(bad_loop)

        # 验证 desktop_updater.fetch_update_manifest 对 windowsPortable 与 ios.pwaUrl 的绝对路径规范化
        st = lbs.LanPushState(enabled_platforms=['windows', 'ios'])
        self.srv = lbs.LanPushServer(port=0, push_state=st, bank_root=self.bank_dir, release_root=self.rel_dir, enable_udp=False)
        self.srv.start()
        res = desktop_updater.fetch_update_manifest(f'http://127.0.0.1:{self.srv.port}/update.json')
        self.assertTrue(res['ok'])
        mf = res['manifest']
        self.assertTrue(mf['windowsPortable']['url'].startswith(f'http://127.0.0.1:{self.srv.port}/updates/'))
        self.assertTrue(mf['ios']['url'].startswith(f'http://127.0.0.1:{self.srv.port}/updates/'))
        self.assertTrue(mf['ios']['pwaUrl'].startswith(f'http://127.0.0.1:{self.srv.port}/updates/'))

    def test_launcher_config_and_artifact_summary(self):
        """验证多平台启动台配置读写、平台筛选解析及产物扫描摘要"""
        cfg_file = os.path.join(self.tmp_dir, 'cfg.json')
        saved = lpl.save_launcher_config({
            'platforms': ['ios', 'windows', 'invalid_platform'],
            'port': 8899,
            'force_patch': True,
            'enable_banks': False,
        }, cfg_path=cfg_file)
        self.assertEqual(saved['platforms'], ['windows', 'ios'])
        loaded = lpl.load_launcher_config(cfg_path=cfg_file)
        self.assertEqual(loaded['platforms'], ['windows', 'ios'])
        self.assertEqual(loaded['port'], 8899)
        self.assertTrue(loaded['force_patch'])
        self.assertFalse(loaded['enable_banks'])

        sel = lpl.parse_platform_selection({'qsup': True, 'ios': True, 'windows': False})
        self.assertEqual(sel, ['qsup', 'ios'])

        summary = lpl.get_platform_artifact_summaries(release_root=self.rel_dir)
        self.assertEqual(summary['version'], '1.0.28')
        for pk in lbs.ALL_PLATFORMS:
            self.assertTrue(summary['platforms'][pk]['available'], f'{pk} 应扫描到可用产物')


if __name__ == '__main__':
    unittest.main(verbosity=2)
