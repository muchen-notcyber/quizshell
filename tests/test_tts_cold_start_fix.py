# -*- coding: utf-8 -*-
"""Windows SherpaDesktopManager 冷启动等待与失败快速退出回归测试。"""

import io
import os
import sys
import wave
import unittest
from unittest import mock

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

import sherpa_desktop  # noqa: E402


class _FakeModel:
    def synthesize_wav(self, text, wav_f, syn_config=None):
        wav_f.setnchannels(1)
        wav_f.setsampwidth(2)
        wav_f.setframerate(22050)
        wav_f.writeframes(b"\x01\x00" * 100)


class _FakeSynthesisConfig:
    def __init__(self, length_scale=1.0):
        self.length_scale = length_scale


class _FakePiperModule:
    SynthesisConfig = _FakeSynthesisConfig


class TestTtsColdStartFix(unittest.TestCase):
    def _make_bare_manager(self):
        with mock.patch.object(sherpa_desktop.SherpaDesktopManager, "init_default_voice"):
            return sherpa_desktop.SherpaDesktopManager(base_dir=ROOT_DIR, storage_dir=ROOT_DIR)

    def test_synthesize_waits_past_4s_while_loading_and_succeeds(self):
        """冷启动加载超过 4 秒（>40 次轮询）才完成时，synthesize 不应提前超时返回 None。"""
        mgr = self._make_bare_manager()
        mgr._loading_voice_id = "gaokao_female"
        mgr.loaded_model = None
        mgr.engine_error = ""

        sleeps = [0]

        def fake_sleep(_sec):
            sleeps[0] += 1
            if sleeps[0] == 55:
                # 模拟 5.5 秒后后台加载线程完成模型赋值并清除 _loading_voice_id
                mgr.loaded_model = _FakeModel()
                mgr._loading_voice_id = ""
                mgr.engine_ready = True

        with mock.patch.object(sherpa_desktop.time, "sleep", side_effect=fake_sleep), \
             mock.patch.dict(sys.modules, {"piper": _FakePiperModule}):
            wav_bytes = mgr.synthesize("hello world", speed=0.85)

        self.assertIsNotNone(wav_bytes, "模型在 5.5s 就绪后必须成功返回 WAV，禁止退化系统语音")
        self.assertTrue(wav_bytes.startswith(b"RIFF"))
        self.assertEqual(sleeps[0], 55)
        with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
            self.assertEqual(wf.getnframes(), 100)

    def test_synthesize_exits_fast_when_load_already_failed(self):
        """引擎明确初始化失败且未在加载时，应立即退出返回 None 以即时降级系统语音。"""
        mgr = self._make_bare_manager()
        mgr._loading_voice_id = ""
        mgr.loaded_model = None
        mgr.engine_error = "onnx load failed"

        sleeps = [0]

        def fake_sleep(_sec):
            sleeps[0] += 1

        with mock.patch.object(sherpa_desktop.time, "sleep", side_effect=fake_sleep):
            wav_bytes = mgr.synthesize("hello world", speed=0.85)

        self.assertIsNone(wav_bytes)
        self.assertEqual(sleeps[0], 0, "已明确失败时不得空等 4 秒")


if __name__ == "__main__":
    unittest.main()
