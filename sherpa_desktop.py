# -*- coding: utf-8 -*-
"""
刷题壳 · Windows 原生离线神经语音管理器 (Sherpa-ONNX / Piper)
- 与 Android 端 com.quizshell.app.SherpaTtsManager 100% 逐行对齐
- 音色模型列表、命名、体积、下载源与回调查完全一致：
  1. gaokao_female（高考标准女声 lessac）：内置开箱即用，离线可用
  2. young_female（年轻美音女声 hfc_female）：HF国内镜像下载（约60MB）
  3. gaokao_male（高考标准男声 ryan）：HF国内镜像下载（约60MB）
  4. uncle_male（低沉大叔音 danny）：HF国内镜像下载（约60MB）
- 使用真实 Piper 神经网络离线生成高保真音频，支持 0.5x ~ 1.0x 动态语速与即时试听
"""

import os
import sys
import json
import io
import re
import time
import wave
import hashlib
import threading
import urllib.error
import urllib.parse
import urllib.request
import ssl
# piper 改为按需延迟懒加载，防止在应用启动时阻塞 Python 主进程与窗口弹出

HF_MIRROR = "https://hf-mirror.com/csukuangfj/"

VOICES = [
    {
        "id": "gaokao_female",
        "name": "高考标准女声",
        "builtin": True,
        "hf_repo": None,
        "hf_model_file": "model.onnx",
        "size_mb": 18
    },
    {
        "id": "young_female",
        "name": "年轻美音女声",
        "builtin": False,
        "hf_repo": "vits-piper-en_US-hfc_female-medium",
        "hf_model_file": "en_US-hfc_female-medium.onnx",
        "size_mb": 60
    },
    {
        "id": "gaokao_male",
        "name": "高考标准男声",
        "builtin": False,
        "hf_repo": "vits-piper-en_US-ryan-medium",
        "hf_model_file": "en_US-ryan-medium.onnx",
        "size_mb": 60
    },
    {
        "id": "uncle_male",
        "name": "低沉大叔音",
        "builtin": False,
        "hf_repo": "vits-piper-en_US-danny-low",
        "hf_model_file": "en_US-danny-low.onnx",
        "size_mb": 60
    }
]

class SherpaDesktopManager:
    def __init__(self, base_dir, storage_dir, js_evaluator=None):
        self.base_dir = base_dir
        self.storage_dir = storage_dir
        self.voices_dir = os.path.join(storage_dir, 'sherpa', 'voices')
        os.makedirs(self.voices_dir, exist_ok=True)

        self.builtin_dir = os.path.join(base_dir, 'models', 'gaokao_female')
        self.presets_dir = os.path.join(base_dir, 'models', 'presets')

        self.loaded_voice_id = "gaokao_female"
        self.loaded_model = None
        self.engine_ready = False
        self.engine_error = ""

        self.downloading_voice = None
        self.download_progress = 0
        self.download_error = None
        self.download_error_voice = None
        self._loading_voice_id = ""
        self._load_seq = 0

        self.js_evaluator = js_evaluator  # 必须在 init_default_voice 前赋值，避免初始化通知丢失
        self._lock = threading.Lock()
        self._load_lock = threading.Lock()
        self._synth_lock = threading.Lock()

        # 加载首选音色（读取保存的配置或默认高考标准女声）
        self.init_default_voice()

    def set_js_evaluator(self, fn):
        self.js_evaluator = fn

    def notify_js(self, script):
        if self.js_evaluator:
            try:
                self.js_evaluator(script)
            except Exception:
                pass

    def get_voice_info(self, voice_id):
        for v in VOICES:
            if v["id"] == voice_id:
                return v
        return None

    def is_voice_installed(self, voice_id):
        try:
            if voice_id == "gaokao_female":
                model_file = os.path.join(self.builtin_dir, "model.onnx")
                json_file = os.path.join(self.builtin_dir, "model.onnx.json")
                return os.path.isfile(model_file) and os.path.isfile(json_file)

            v_dir = os.path.join(self.voices_dir, voice_id)
            model_file = os.path.join(v_dir, "model.onnx")
            json_file = os.path.join(v_dir, "model.onnx.json")
            return os.path.isfile(model_file) and os.path.isfile(json_file) and os.path.getsize(model_file) > 1000000
        except OSError:
            return False

    def get_status_dict(self):
        with self._lock:
            voices_status = []
            for v in VOICES:
                v_id = v["id"]
                installed = self.is_voice_installed(v_id)
                dl = (v_id == self.downloading_voice)
                has_err = (v_id == self.download_error_voice and self.download_error)
                voices_status.append({
                    "id": v_id,
                    "name": v["name"],
                    "builtin": v["builtin"],
                    "installed": installed,
                    "sizeMB": v["size_mb"],
                    "downloading": dl,
                    "progress": self.download_progress if dl else 0,
                    "error": self.download_error if has_err else ""
                })

            return {
                "ready": self.engine_ready,
                "loading": bool(self._loading_voice_id),
                "voice": self.loaded_voice_id,
                "loadingVoice": self._loading_voice_id,
                "loadProgress": 0,
                "engineError": self.engine_error,
                "voices": voices_status
            }

    def init_default_voice(self):
        cfg_path = os.path.join(self.storage_dir, "sherpa_voice_cfg.json")
        voice_id = "gaokao_female"
        if os.path.exists(cfg_path):
            try:
                with open(cfg_path, 'r', encoding='utf-8') as f:
                    saved = json.load(f).get("voice")
                    if saved and self.is_voice_installed(saved):
                        voice_id = saved
            except Exception:
                pass
        self.load_voice(voice_id)

    def get_espeak_dir(self):
        """动态寻找 piper 的 espeak-ng-data 字典目录，兼容单文件打包与开发运行"""
        if getattr(sys, 'frozen', False) and hasattr(sys, '_MEIPASS'):
            candidates = [
                os.path.join(sys._MEIPASS, 'piper', 'espeak-ng-data'),
                os.path.join(sys._MEIPASS, 'espeak-ng-data'),
            ]
            for c in candidates:
                if os.path.exists(c):
                    return c
        c2 = os.path.join(self.base_dir, 'piper', 'espeak-ng-data')
        if os.path.exists(c2):
            return c2
        try:
            import piper
            pkg_dir = os.path.dirname(piper.__file__)
            c3 = os.path.join(pkg_dir, 'espeak-ng-data')
            if os.path.exists(c3):
                return c3
        except Exception:
            pass
        return None

    @staticmethod
    def _sync_model_sample_rate(model):
        """校验并同步 ONNX 元数据中的真实采样率，防止 JSON 配置错配导致变调失真。

        参数:
            model: piper.PiperVoice 实例或包含 session 与 config 的模型对象
        返回:
            校正后的采样率整数；若无法读取元数据则返回原配置值或 None
        """
        cfg = getattr(model, "config", None)
        current_sr = getattr(cfg, "sample_rate", None)
        session = getattr(model, "session", None)
        if cfg is None or session is None:
            return current_sr
        try:
            meta = session.get_modelmeta()
            meta_map = getattr(meta, "custom_metadata_map", None) or {}
            raw_sr = meta_map.get("sample_rate")
            if raw_sr is None:
                return current_sr
            meta_sr = int(str(raw_sr).strip())
            if meta_sr > 0 and meta_sr != current_sr:
                cfg.sample_rate = meta_sr
                return meta_sr
        except Exception:
            pass
        return current_sr

    def load_voice(self, voice_id):
        info = self.get_voice_info(voice_id)
        if not info or not self.is_voice_installed(voice_id):
            return False
        with self._lock:
            self._load_seq += 1
            req_seq = self._load_seq
            self._loading_voice_id = voice_id

        def _loader():
            with self._load_lock:
                with self._lock:
                    if req_seq != self._load_seq:
                        return
                    self._loading_voice_id = voice_id
                self.sync_status_to_js(emit_event=False)
                try:
                    if voice_id == "gaokao_female":
                        model_path = os.path.join(self.builtin_dir, "model.onnx")
                        config_path = os.path.join(self.builtin_dir, "model.onnx.json")
                    else:
                        v_dir = os.path.join(self.voices_dir, voice_id)
                        model_path = os.path.join(v_dir, "model.onnx")
                        config_path = os.path.join(v_dir, "model.onnx.json")

                    import piper
                    espeak_dir = self.get_espeak_dir()
                    if espeak_dir:
                        model = piper.PiperVoice.load(model_path=model_path, config_path=config_path, espeak_data_dir=espeak_dir)
                    else:
                        model = piper.PiperVoice.load(model_path=model_path, config_path=config_path)
                    self._sync_model_sample_rate(model)

                    with self._lock, self._synth_lock:
                        if req_seq != self._load_seq:
                            return
                        self.loaded_model = model
                        self.loaded_voice_id = voice_id
                        self.engine_ready = True
                        self.engine_error = ""
                        self._loading_voice_id = ""

                    # 保存配置
                    cfg_path = os.path.join(self.storage_dir, "sherpa_voice_cfg.json")
                    try:
                        with open(cfg_path, 'w', encoding='utf-8') as f:
                            json.dump({"voice": voice_id}, f)
                    except Exception:
                        pass

                    # 先同步状态字典，再仅触发一次 ready 通知，避免前端重复试听
                    self.sync_status_to_js(emit_event=False)
                    self.notify_js(f"window.__sherpaEngineState && window.__sherpaEngineState('ready', {json.dumps(voice_id)});")
                except Exception as e:
                    with self._lock:
                        if req_seq != self._load_seq:
                            return
                        self.engine_error = str(e)
                        self._loading_voice_id = ""
                    self.sync_status_to_js(emit_event=False)
                    self.notify_js(f"window.__sherpaEngineState && window.__sherpaEngineState('failed', {json.dumps(voice_id)});")

        t = threading.Thread(target=_loader, daemon=True)
        t.start()
        return True

    @staticmethod
    def _is_trusted_ssl_fallback_host(url_str):
        try:
            host = (urllib.parse.urlsplit(str(url_str or '')).hostname or '').lower()
        except Exception:
            return False
        if not host:
            return False
        trusted_roots = ('hf-mirror.com', 'huggingface.co', 'hf.co')
        return any(host == r or host.endswith('.' + r) for r in trusted_roots)

    @staticmethod
    def _create_certifi_strict_context():
        """尝试使用 certifi CA 证书束构建严格校验证书的 TLS 上下文，绝不关闭证书校验。"""
        try:
            import certifi
            ca_path = certifi.where()
            if ca_path and os.path.isfile(ca_path):
                ctx = ssl.create_default_context(cafile=ca_path)
                ctx.check_hostname = True
                ctx.verify_mode = ssl.CERT_REQUIRED
                return ctx
        except Exception:
            pass
        return None

    def _urlopen_resilient(self, req, timeout):
        """始终强制严格 TLS 证书与主机名校验；若系统根证书缺失，仅对受信域名尝试 certifi 证书束重试，严禁禁用证书校验。"""
        strict_ctx = ssl.create_default_context()
        strict_ctx.check_hostname = True
        strict_ctx.verify_mode = ssl.CERT_REQUIRED
        try:
            return urllib.request.urlopen(req, timeout=timeout, context=strict_ctx)
        except urllib.error.URLError as err:
            reason = getattr(err, 'reason', None)
            if isinstance(reason, ssl.SSLCertVerificationError) and self._is_trusted_ssl_fallback_host(getattr(req, 'full_url', '')):
                certifi_ctx = self._create_certifi_strict_context()
                if certifi_ctx is not None:
                    return urllib.request.urlopen(req, timeout=timeout, context=certifi_ctx)
            raise
        except ssl.SSLCertVerificationError:
            if self._is_trusted_ssl_fallback_host(getattr(req, 'full_url', '')):
                certifi_ctx = self._create_certifi_strict_context()
                if certifi_ctx is not None:
                    return urllib.request.urlopen(req, timeout=timeout, context=certifi_ctx)
            raise

    def download_voice(self, voice_id):
        info = self.get_voice_info(voice_id)
        if not info or info["builtin"] or self.is_voice_installed(voice_id):
            return False

        with self._lock:
            if self.downloading_voice:
                return False
            self.downloading_voice = voice_id
            self.download_progress = 0
            self.download_error = None
            self.download_error_voice = None
        self.sync_status_to_js(emit_event=False)

        def _downloader():
            v_dir = os.path.join(self.voices_dir, voice_id)
            os.makedirs(v_dir, exist_ok=True)
            model_tmp = os.path.join(v_dir, "model.onnx.part")
            model_final = os.path.join(v_dir, "model.onnx")
            json_tmp = os.path.join(v_dir, "model.onnx.json.part")
            json_final = os.path.join(v_dir, "model.onnx.json")

            try:
                # 1. 准备配置文件（若 presets 存在则直接复制，否则优先国内镜像在线下载并做 JSON 严格校验 + 原子落盘）
                preset_json = os.path.join(self.presets_dir, f"{voice_id}.onnx.json")
                if os.path.exists(preset_json):
                    import shutil
                    shutil.copy2(preset_json, json_final)
                else:
                    json_urls = {
                        'young_female': [
                            'https://hf-mirror.com/rhasspy/piper-voices/resolve/main/en/en_US/hfc_female/medium/en_US-hfc_female-medium.onnx.json',
                            'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/hfc_female/medium/en_US-hfc_female-medium.onnx.json',
                        ],
                        'gaokao_male': [
                            'https://hf-mirror.com/rhasspy/piper-voices/resolve/main/en/en_US/ryan/medium/en_US-ryan-medium.onnx.json',
                            'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/ryan/medium/en_US-ryan-medium.onnx.json',
                        ],
                        'uncle_male': [
                            'https://hf-mirror.com/rhasspy/piper-voices/resolve/main/en/en_US/danny/low/en_US-danny-low.onnx.json',
                            'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/danny/low/en_US-danny-low.onnx.json',
                        ]
                    }
                    candidates = json_urls.get(voice_id, [])
                    json_downloaded = False
                    for j_url in candidates:
                        try:
                            req = urllib.request.Request(j_url, headers={'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'})
                            with self._urlopen_resilient(req, timeout=20) as resp:
                                if getattr(resp, 'status', 200) != 200:
                                    raise RuntimeError(f"JSON HTTP 状态码异常: {getattr(resp, 'status', 0)}")
                                raw_json = resp.read()
                                parsed_json = json.loads(raw_json.decode('utf-8'))
                                if not isinstance(parsed_json, dict):
                                    raise ValueError("音色配置 JSON 非对象结构")
                                with open(json_tmp, 'wb') as f:
                                    f.write(raw_json)
                                os.replace(json_tmp, json_final)
                                json_downloaded = True
                                break
                        except Exception:
                            if os.path.exists(json_tmp):
                                try: os.remove(json_tmp)
                                except Exception: pass
                            continue
                    if not json_downloaded and not os.path.exists(json_final):
                        raise RuntimeError(f"无法下载音色配置文件: {voice_id}")

                # 2. 多源容错下载大模型（优先国内镜像源，失败时回退 HuggingFace 官方直连源）
                model_urls = [
                    f"https://hf-mirror.com/csukuangfj/{info['hf_repo']}/resolve/main/{info['hf_model_file']}",
                    f"https://huggingface.co/csukuangfj/{info['hf_repo']}/resolve/main/{info['hf_model_file']}",
                ]

                download_ok = False
                last_err = None

                for url in model_urls:
                    try:
                        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'})
                        with self._urlopen_resilient(req, timeout=45) as resp:
                            if getattr(resp, 'status', 200) != 200:
                                raise RuntimeError(f"HTTP 状态码异常: {getattr(resp, 'status', 0)}")
                            total_len = int(resp.headers.get('Content-Length', 0))
                            max_model_bytes = 256 * 1024 * 1024
                            if total_len > max_model_bytes:
                                raise RuntimeError(f"模型文件体积超出安全上限 ({total_len})")
                            downloaded = 0
                            last_pct = -1
                            hasher = hashlib.sha256()

                            with open(model_tmp, 'wb') as out_f:
                                while True:
                                    chunk = resp.read(64 * 1024)
                                    if not chunk:
                                        break
                                    downloaded += len(chunk)
                                    if downloaded > max_model_bytes:
                                        raise RuntimeError(f"模型下载体积超出安全上限 ({downloaded})")
                                    out_f.write(chunk)
                                    hasher.update(chunk)
                                    if total_len > 0:
                                        pct = int(downloaded * 100 / total_len)
                                        if pct != last_pct:
                                            last_pct = pct
                                            with self._lock:
                                                self.download_progress = pct
                                            self.notify_js(f"window.__sherpaDownloadProgress && window.__sherpaDownloadProgress({json.dumps(voice_id)}, {pct});")

                            if downloaded <= 1000000 or (total_len > 0 and downloaded != total_len):
                                raise RuntimeError(f"下载数据未完整接收或非有效模型 ({downloaded}/{total_len})")

                            expected_sha = str(info.get("sha256") or "").strip().lower()
                            if not expected_sha:
                                etag = str(resp.headers.get("X-Linked-Etag") or resp.headers.get("ETag") or "").strip().strip('"').lower()
                                if re.fullmatch(r"[0-9a-f]{64}", etag):
                                    expected_sha = etag
                            actual_sha = hasher.hexdigest().lower()
                            if expected_sha and actual_sha != expected_sha:
                                raise RuntimeError(f"模型 SHA-256 校验失败 ({actual_sha[:12]} != {expected_sha[:12]})")

                            download_ok = True
                            break
                    except Exception as err:
                        last_err = err
                        if os.path.exists(model_tmp):
                            try: os.remove(model_tmp)
                            except Exception: pass
                        continue

                if not download_ok:
                    raise RuntimeError(f"所有下载源均失败: {last_err}")

                # 原子替换
                os.replace(model_tmp, model_final)

                with self._lock:
                    self.downloading_voice = None
                    self.download_progress = 100
                    self.download_error = None
                    self.download_error_voice = None
                self.sync_status_to_js(emit_event=False)
                self.notify_js(f"window.__sherpaDownloadDone && window.__sherpaDownloadDone({json.dumps(voice_id)}, true);")

                # 下载完成后自动切到新音色并加载
                self.load_voice(voice_id)

            except Exception as e:
                with self._lock:
                    self.downloading_voice = None
                    self.download_progress = 0
                    self.download_error = str(e)
                    self.download_error_voice = voice_id
                for tmp_f in (model_tmp, json_tmp):
                    if os.path.exists(tmp_f):
                        try: os.remove(tmp_f)
                        except Exception: pass
                self.sync_status_to_js(emit_event=False)
                self.notify_js(f"window.__sherpaDownloadDone && window.__sherpaDownloadDone({json.dumps(voice_id)}, false);")

        t = threading.Thread(target=_downloader, daemon=True)
        t.start()
        return True

    def delete_voice(self, voice_id):
        info = self.get_voice_info(voice_id)
        if not info or info["builtin"]:
            return False

        was_loaded = False
        with self._load_lock:
            with self._lock, self._synth_lock:
                if self.downloading_voice == voice_id or self._loading_voice_id == voice_id:
                    return False
                if self.loaded_voice_id == voice_id:
                    was_loaded = True
                    self.loaded_model = None
                    self.loaded_voice_id = ""
                    self.engine_ready = False

            v_dir = os.path.join(self.voices_dir, voice_id)
            if os.path.exists(v_dir):
                import shutil
                try:
                    shutil.rmtree(v_dir)
                except OSError:
                    shutil.rmtree(v_dir, ignore_errors=True)
            if os.path.exists(v_dir):
                return False

        if was_loaded:
            self.load_voice("gaokao_female")
        else:
            self.sync_status_to_js(emit_event=False)
        return True

    def sync_status_to_js(self, emit_event=True):
        st = json.dumps(self.get_status_dict())
        if emit_event:
            self.notify_js(
                f"window.__sherpaCurrentStatus = {st}; "
                f"window.__sherpaEngineState && window.__sherpaEngineState('{ 'ready' if self.engine_ready else 'idle' }', {json.dumps(self.loaded_voice_id)});"
            )
        else:
            self.notify_js(f"window.__sherpaCurrentStatus = {st};")

    def synthesize(self, text, speed=0.85):
        """合成 WAV 二进制流，支持冷启动模型加载等待、空闲自愈与语速动态调节。"""
        clean_text = (text or '').strip()
        if not clean_text:
            return None

        # 纯标点符号不含有效音素，piper 不会写入音频帧并会触发 wave.Error，提前跳过
        if not re.search(r'[A-Za-z0-9\u4e00-\u9fff]', clean_text):
            return None

        # 一阶段等待（最多 4 秒）：模型加载中等待就绪，明确失败则立即退出走系统兜底
        model = None
        is_loading = False
        has_err = False
        for _ in range(40):
            with self._lock:
                model = self.loaded_model
                is_loading = bool(self._loading_voice_id)
                has_err = bool(self.engine_error)
            if model or (not is_loading and has_err):
                break
            time.sleep(0.1)

        # 若仍未就绪且既未在加载也无错误，说明处于空闲态，主动触发一次自愈预热后再进入二阶段等待
        if not model and not is_loading and not has_err:
            try:
                self.init_default_voice()
            except Exception:
                pass
            with self._lock:
                model = self.loaded_model
                is_loading = bool(self._loading_voice_id)
                has_err = bool(self.engine_error)

        # 二阶段等待（最多再等 16 秒，共 20 秒）：仅当仍在异步加载时继续等待大模型加载完成
        if not model and is_loading:
            for _ in range(160):
                time.sleep(0.1)
                with self._lock:
                    model = self.loaded_model
                    is_loading = bool(self._loading_voice_id)
                if model or not is_loading:
                    break

        if not model:
            return None

        try:

            # 映射 speed -> length_scale
            base_speed = float(speed) if speed else 0.85
            if base_speed <= 0:
                base_speed = 0.85
            length_scale = 1.0 / base_speed

            import piper
            syn_cfg = piper.SynthesisConfig(length_scale=length_scale)

            buf = io.BytesIO()
            with self._synth_lock:
                # 再次确认模型未被删除或替换，避免在推理期间文件句柄或对象失效
                active_model = self.loaded_model
                if not active_model:
                    return None
                with wave.open(buf, 'wb') as wav_f:
                    active_model.synthesize_wav(clean_text, wav_f, syn_config=syn_cfg)

            return buf.getvalue()
        except Exception as e:
            print(f"[SherpaDesktop] Synthesize error: {e}")
            return None
