# -*- coding: utf-8 -*-
"""桌面端 WebView2 注入桥接脚本生成器（window.__SecurityEngine）。"""

import copy
import json
import os

from desktop import _resolve_app_attr
from desktop.network import get_lan_ips


def get_initial_bridge_payload():
    """收集前端启动瞬间所需的同步初始化状态（激活状态、Sherpa 音色快照、局域网线索）。"""
    load_act_fn = _resolve_app_attr('load_activation_text')
    saved_act = load_act_fn()
    saved_act_json = json.dumps(saved_act) if saved_act else 'null'

    sherpa_mgr = _resolve_app_attr('_SHERPA_MGR', None)
    storage_dir = _resolve_app_attr('STORAGE_DIR')
    is_voice_fn = _resolve_app_attr('_is_voice_installed_fast')
    default_sherpa_status = _resolve_app_attr('DEFAULT_SHERPA_STATUS', DEFAULT_SHERPA_STATUS)

    if sherpa_mgr:
        initial_sherpa_status = json.dumps(sherpa_mgr.get_status_dict(), ensure_ascii=False)
    else:
        cfg_path = os.path.join(storage_dir, "sherpa_voice_cfg.json")
        cur_v = "gaokao_female"
        if os.path.exists(cfg_path):
            try:
                with open(cfg_path, 'r', encoding='utf-8') as f:
                    cfg_obj = json.load(f)
                    cur_v = cfg_obj.get('voice') or cfg_obj.get('currentVoice') or 'gaokao_female'
            except Exception:
                pass
        if not is_voice_fn(cur_v):
            cur_v = "gaokao_female"
        st_copy = (
            copy.deepcopy(DEFAULT_SHERPA_STATUS)
            if default_sherpa_status is DEFAULT_SHERPA_STATUS
            else copy.deepcopy(default_sherpa_status)
        )
        st_copy["voice"] = cur_v
        for v in st_copy["voices"]:
            v["installed"] = is_voice_fn(v["id"])
        initial_sherpa_status = json.dumps(st_copy, ensure_ascii=False)

    lan_ip_fn = _resolve_app_attr('get_lan_ips', get_lan_ips)
    lan_ips = lan_ip_fn()
    lan_hint_obj = {"ip": lan_ips[0], "ips": lan_ips} if lan_ips else None
    lan_hint_json_str = json.dumps(json.dumps(lan_hint_obj, ensure_ascii=False)) if lan_hint_obj else '""'
    return saved_act_json, initial_sherpa_status, lan_hint_json_str


def build_desktop_bridge_js():
    """生成桌面原生桥接 JS：虚拟域名 https://app.quizshell.local 下直走 pywebview.api，回退端口下兼容 /__api/*。"""
    saved_act_json, initial_sherpa_status, lan_hint_json_str = get_initial_bridge_payload()
    device_id = _resolve_app_attr('DEVICE_ID', '')
    virtual_host = _resolve_app_attr('VIRTUAL_HOST', 'app.quizshell.local')

    tpl = r"""(function() {
  var DEVICE_ID = __DEVICE_ID__;
  var SAVED_ACT = __SAVED_ACT__;
  window.__QUIZSHELL_DESKTOP__ = true;
  window.__sherpaCurrentStatus = __SHERPA_STATUS__;
  window.__lanHintCache = __LAN_HINT__;

  function isVirtualHost() {
    try { return Boolean(window.location && window.location.hostname === '__VIRTUAL_HOST__'); }
    catch (e) { return false; }
  }

  function hasPyApi() {
    return Boolean(window.pywebview && window.pywebview.api);
  }

  function waitPyApi(timeoutMs) {
    if (hasPyApi()) return Promise.resolve(window.pywebview.api);
    return new Promise(function(resolve, reject) {
      var settled = false;
      var limit = timeoutMs || 4500;
      var pollTimer = null;
      var failTimer = null;
      function cleanup() {
        if (pollTimer) clearInterval(pollTimer);
        if (failTimer) clearTimeout(failTimer);
        window.removeEventListener('pywebviewready', onReady);
      }
      function check() {
        if (settled) return;
        if (hasPyApi()) {
          settled = true;
          cleanup();
          resolve(window.pywebview.api);
        }
      }
      function onReady() { check(); }
      window.addEventListener('pywebviewready', onReady);
      pollTimer = setInterval(check, 25);
      failTimer = setTimeout(function() {
        if (settled) return;
        settled = true;
        cleanup();
        if (hasPyApi()) resolve(window.pywebview.api);
        else reject(new Error('pywebview.api unavailable'));
      }, limit);
    });
  }

  function b64ToWavBlob(b64) {
    var bin = atob(String(b64 || ''));
    var len = bin.length;
    var u8 = new Uint8Array(len);
    for (var i = 0; i < len; i++) u8[i] = bin.charCodeAt(i);
    return new Blob([u8], { type: 'audio/wav' });
  }

  // 1. 自动恢复已激活状态（跨 Origin 与本地持久化双保险，并动态向原生桥同步最新状态防重载复活已撤销态）
  try {
    if (SAVED_ACT && !localStorage.getItem('quiz_activation_state')) {
      localStorage.setItem('quiz_activation_state', SAVED_ACT);
    }
  } catch(e) {}

  function syncNativeActivationState() {
    try {
      if (!(isVirtualHost() || hasPyApi())) return Promise.resolve(SAVED_ACT);
      return waitPyApi(3000).then(function(api) {
        if (!api || typeof api.get_activation !== 'function') return SAVED_ACT;
        return api.get_activation();
      }).then(function(latest) {
        var norm = latest ? String(latest) : '';
        SAVED_ACT = norm;
        try {
          if (norm) {
            localStorage.setItem('quiz_activation_state', norm);
          } else {
            localStorage.removeItem('quiz_activation_state');
          }
        } catch(e) {}
        return norm;
      }).catch(function() { return SAVED_ACT; });
    } catch(e) { return Promise.resolve(SAVED_ACT); }
  }

  // 2. 构建与 Android APK 100% 对齐的 Sherpa-ONNX 原生桥
  function syncSherpaStatus() {
    try {
      if (isVirtualHost() || hasPyApi()) {
        return waitPyApi(3000).then(function(api) {
          return api.sherpa_status();
        }).then(function(raw) {
          var st = typeof raw === 'string' ? JSON.parse(raw) : raw;
          if (st) window.__sherpaCurrentStatus = st;
        }).catch(function(){});
      }
      return fetch('/__api/sherpa/status')
        .then(function(r) { return r.ok ? r.json() : null; })
        .then(function(st) { if (st) window.__sherpaCurrentStatus = st; })
        .catch(function(){});
    } catch(e) {}
  }

  if (isVirtualHost() || hasPyApi()) {
    syncNativeActivationState();
    syncSherpaStatus();
  }

  function cleanupSherpaAudio(revokeOnly) {
    try {
      if (window.__sherpaAbort) {
        window.__sherpaAbort.abort();
        window.__sherpaAbort = null;
      }
    } catch(e) {}
    try {
      if (window.__sherpaAudio) {
        window.__sherpaAudio.onended = null;
        window.__sherpaAudio.onerror = null;
        if (!revokeOnly) window.__sherpaAudio.pause();
      }
    } catch(e) {}
    try {
      if (window.__sherpaAudioUrl) {
        URL.revokeObjectURL(window.__sherpaAudioUrl);
        window.__sherpaAudioUrl = null;
      }
    } catch(e) {}
  }

  function primeSherpaAudio() {
    try {
      if (!window.__sherpaAudio) {
        window.__sherpaAudio = new Audio();
      }
      if (!window.__sherpaAudioPrimed) {
        window.__sherpaAudioPrimed = true;
        window.__sherpaAudio.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
        var p = window.__sherpaAudio.play();
        if (p && typeof p.catch === 'function') p.catch(function(){});
      } else {
        window.__sherpaAudio.pause();
      }
    } catch(e) {}
  }

  function synthesizeBlob(text, speed, ctrl) {
    if (isVirtualHost() || hasPyApi()) {
      return waitPyApi(8000).then(function(api) {
        return api.sherpa_synthesize_b64(String(text || ''), Number(speed || 0.85));
      }).then(function(b64) {
        if (ctrl && ctrl.signal && ctrl.signal.aborted) {
          var abortErr = new Error('Aborted');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        if (!b64) throw new Error('Synthesize failed');
        return b64ToWavBlob(b64);
      });
    }
    return fetch('/__api/sherpa/synthesize', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({text: text, speed: speed || 0.85}),
      signal: ctrl ? ctrl.signal : undefined
    }).then(function(res) {
      if (!res.ok) throw new Error('Synthesize failed: ' + res.status);
      return res.blob();
    });
  }

  window.__SecurityEngine = {
    getAndroidId: function() { return DEVICE_ID; },

    setWindowFullscreen: function(enabled) {
      return waitPyApi(3000).then(function(api) { return api.set_window_fullscreen(enabled); });
    },

    saveActivationState: function(jsonStr) {
      SAVED_ACT = jsonStr;
      try {
        if (isVirtualHost() || hasPyApi()) {
          waitPyApi(3000).then(function(api) { return api.save_activation(String(jsonStr || '')); }).catch(function(){});
          return;
        }
        fetch('/__api/save_activation', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: jsonStr
        }).catch(function(){});
      } catch(e) {}
    },

    getActivationState: function() {
      return SAVED_ACT;
    },

    isNativeActivated: function() {
      return waitPyApi(3000)
        .then(function(api) { return api.is_native_activated(); })
        .catch(function(){ return false; });
    },

    verifyOfflineActivation: function(codeInput) {
      return waitPyApi(3000)
        .then(function(api) { return api.verify_offline_activation(String(codeInput || '')); })
        .catch(function(){ return '{"ok":false,"error":"native_bridge_unavailable"}'; });
    },

    deriveBankKeyV4: function(tenantId) {
      return waitPyApi(3000)
        .then(function(api) { return api.derive_bank_key_v4(String(tenantId || '')); })
        .catch(function(){ return ''; });
    },

    setActivationState: function(jsonStr) {
      return this.saveActivationState(jsonStr);
    },

    exitApp: function() {
      try {
        if (isVirtualHost() || hasPyApi()) {
          waitPyApi(2000).then(function(api) { return api.exit_app(); }).catch(function(){});
          return;
        }
        fetch('/__api/exit_app', { method: 'POST' }).catch(function(){});
      } catch(e) {}
    },

    pendingImportInfo: function() {
      if (isVirtualHost() || hasPyApi()) {
        return waitPyApi(3000).then(function(api) { return api.pending_import_info(); }).catch(function(){ return ''; });
      }
      try {
        var xhr = new XMLHttpRequest();
        xhr.open('GET', '/__api/pending_import/info', false);
        xhr.send(null);
        return xhr.status === 200 ? (xhr.responseText || '') : '';
      } catch(e) { return ''; }
    },

    pendingImportChunk: function(off, len, token) {
      if (isVirtualHost() || hasPyApi()) {
        return waitPyApi(3000).then(function(api) { return api.pending_import_chunk(Number(off) || 0, Number(len) || 262143, Number(token) || 0); }).catch(function(){ return ''; });
      }
      try {
        var xhr = new XMLHttpRequest();
        var q = 'offset=' + encodeURIComponent(off) + '&len=' + encodeURIComponent(len);
        if (token) q += '&token=' + encodeURIComponent(token);
        xhr.open('GET', '/__api/pending_import/chunk?' + q, false);
        xhr.send(null);
        return xhr.status === 200 ? (xhr.responseText || '') : '';
      } catch(e) { return ''; }
    },

    consumePendingImport: function(token) {
      try {
        if (isVirtualHost() || hasPyApi()) {
          waitPyApi(2000).then(function(api) { return api.consume_pending_import(Number(token) || 0); }).catch(function(){});
          return;
        }
        fetch('/__api/pending_import/consume', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({ token: Number(token) || 0 })
        }).catch(function(){});
      } catch(e) {}
    },

    sherpaStatus: function() {
      return JSON.stringify(window.__sherpaCurrentStatus || {});
    },

    sherpaLoadVoice: function(voiceId) {
      if (isVirtualHost() || hasPyApi()) {
        waitPyApi(3000).then(function(api) { return api.sherpa_load_voice(voiceId); }).then(syncSherpaStatus).catch(function(){});
        return true;
      }
      fetch('/__api/sherpa/load_voice', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({voiceId: voiceId})
      }).then(syncSherpaStatus).catch(function(){});
      return true;
    },

    sherpaDownloadVoice: function(voiceId) {
      if (isVirtualHost() || hasPyApi()) {
        waitPyApi(3000).then(function(api) { return api.sherpa_download_voice(voiceId); }).then(syncSherpaStatus).catch(function(){});
        return true;
      }
      fetch('/__api/sherpa/download_voice', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({voiceId: voiceId})
      }).then(syncSherpaStatus).catch(function(){});
      return true;
    },

    sherpaDeleteVoice: function(voiceId) {
      if (isVirtualHost() || hasPyApi()) {
        waitPyApi(3000).then(function(api) { return api.sherpa_delete_voice(voiceId); }).then(syncSherpaStatus).catch(function(){});
        return true;
      }
      fetch('/__api/sherpa/delete_voice', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({voiceId: voiceId})
      }).then(syncSherpaStatus).catch(function(){});
      return true;
    },

    sherpaSpeak: function(text, speed) {
      var seq = (window.__sherpaSpeakSeq = (window.__sherpaSpeakSeq || 0) + 1);
      cleanupSherpaAudio(false);
      var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      window.__sherpaAbort = ctrl;

      primeSherpaAudio();

      synthesizeBlob(text, speed || 0.85, ctrl).then(function(blob) {
        if (seq !== window.__sherpaSpeakSeq) return;
        var url = URL.createObjectURL(blob);
        window.__sherpaAudioUrl = url;
        var audio = window.__sherpaAudio || new Audio();
        window.__sherpaAudio = audio;
        audio.src = url;
        audio.onended = function() {
          if (window.__sherpaAudioUrl === url) {
            URL.revokeObjectURL(url);
            window.__sherpaAudioUrl = null;
          }
          if (seq === window.__sherpaSpeakSeq && typeof window.__sherpaTtsDone === 'function') {
            window.__sherpaTtsDone(true);
          }
        };
        audio.onerror = function() {
          if (window.__sherpaAudioUrl === url) {
            URL.revokeObjectURL(url);
            window.__sherpaAudioUrl = null;
          }
          if (seq === window.__sherpaSpeakSeq && typeof window.__sherpaTtsDone === 'function') {
            window.__sherpaTtsDone(false);
          }
        };
        var p = audio.play();
        if (p && typeof p.catch === 'function') {
          p.catch(function(err) {
            console.warn('[desktop-sherpa] Audio play error:', err);
            if (seq === window.__sherpaSpeakSeq && typeof window.__sherpaTtsDone === 'function') {
              window.__sherpaTtsDone(false);
            }
          });
        }
      }).catch(function(err) {
        if (err && err.name === 'AbortError') return;
        if (seq !== window.__sherpaSpeakSeq) return;
        console.warn('[desktop-sherpa] Synthesize error:', err);
        if (typeof window.__sherpaTtsDone === 'function') {
          window.__sherpaTtsDone(false);
        }
      });
      return true;
    },

    sherpaSpeakQueue: function(jsonList, rate) {
      var list;
      try {
        list = JSON.parse(jsonList || '[]');
      } catch(e) { return false; }
      if (!Array.isArray(list) || !list.length) return false;

      var seq = (window.__sherpaSpeakSeq = (window.__sherpaSpeakSeq || 0) + 1);
      cleanupSherpaAudio(false);
      primeSherpaAudio();

      var idx = 0;
      function nextItem() {
        if (seq !== window.__sherpaSpeakSeq) return;
        if (idx >= list.length) {
          if (typeof window.__sherpaTtsDone === 'function') window.__sherpaTtsDone(true);
          return;
        }
        var text = String(list[idx++] || '').trim();
        if (!text || !/[A-Za-z0-9\u4e00-\u9fff]/.test(text)) { nextItem(); return; }
        var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        window.__sherpaAbort = ctrl;
        synthesizeBlob(text, rate || 0.85, ctrl).then(function(blob) {
          if (seq !== window.__sherpaSpeakSeq) return;
          cleanupSherpaAudio(true);
          var url = URL.createObjectURL(blob);
          window.__sherpaAudioUrl = url;
          var audio = window.__sherpaAudio || new Audio();
          window.__sherpaAudio = audio;
          audio.src = url;
          audio.onended = function() {
            if (window.__sherpaAudioUrl === url) {
              URL.revokeObjectURL(url);
              window.__sherpaAudioUrl = null;
            }
            nextItem();
          };
          audio.onerror = function() {
            if (window.__sherpaAudioUrl === url) {
              URL.revokeObjectURL(url);
              window.__sherpaAudioUrl = null;
            }
            if (seq === window.__sherpaSpeakSeq && typeof window.__sherpaTtsDone === 'function') {
              window.__sherpaTtsDone(false);
            }
          };
          var p = audio.play();
          if (p && typeof p.catch === 'function') {
            p.catch(function() {
              if (seq === window.__sherpaSpeakSeq && typeof window.__sherpaTtsDone === 'function') {
                window.__sherpaTtsDone(false);
              }
            });
          }
        }).catch(function(err) {
          if (err && err.name === 'AbortError') return;
          if (seq === window.__sherpaSpeakSeq && typeof window.__sherpaTtsDone === 'function') {
            window.__sherpaTtsDone(false);
          }
        });
      }
      nextItem();
      return true;
    },

    sherpaStop: function() {
      window.__sherpaSpeakSeq = (window.__sherpaSpeakSeq || 0) + 1;
      cleanupSherpaAudio(false);
      try {
        if (window.__sherpaAudio) {
          window.__sherpaAudio.pause();
          window.__sherpaAudio.removeAttribute('src');
        }
      } catch(e) {}
    },

    lanServerHint: function() {
      try {
        if (isVirtualHost() || hasPyApi()) {
          waitPyApi(2000).then(function(api) { return api.lan_hint(); }).then(function(t) {
            if (t && String(t).indexOf('"ip"') >= 0) window.__lanHintCache = t;
          }).catch(function(){});
          return window.__lanHintCache || '';
        }
        fetch('/__api/lan_hint').then(function(r) { return r.ok ? r.text() : ''; }).then(function(t) {
          if (t && t.indexOf('"ip"') >= 0) window.__lanHintCache = t;
        }).catch(function(){});
      } catch(e) {}
      return window.__lanHintCache || '';
    },

    lanDiscoveryHint: function() {
      var request = (isVirtualHost() || hasPyApi())
        ? waitPyApi(1200).then(function(api) { return api.lan_hint(); })
        : fetch('/__api/lan_hint', { cache: 'no-store' }).then(function(r) { return r.ok ? r.text() : ''; });
      return request.then(function(hint) {
        window.__lanHintCache = hint || '';
        return window.__lanHintCache;
      }).catch(function() { return window.__lanHintCache || ''; });
    },

    getDeviceName: function() {
      if (isVirtualHost() || hasPyApi()) {
        return waitPyApi(2000).then(function(api) { return api.get_device_name(); }).catch(function(){ return 'Windows 电脑'; });
      }
      return fetch('/__api/device_name').then(function(r) { return r.ok ? r.text() : 'Windows 电脑'; }).catch(function(){ return 'Windows 电脑'; });
    },

    lanSyncStart: function(payloadJson) {
      if (isVirtualHost() || hasPyApi()) {
        return waitPyApi(3000).then(function(api) { return api.lan_sync_start(payloadJson || '{}'); });
      }
      return fetch('/__api/lan_sync/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload: payloadJson || '{}' })
      }).then(function(r) { return r.text(); });
    },

    lanSyncStartQuick: function(payloadJson) {
      if (isVirtualHost() || hasPyApi()) {
        return waitPyApi(3000).then(function(api) { return api.lan_sync_start_quick(payloadJson || '{}'); });
      }
      return fetch('/__api/lan_sync/start_quick', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload: payloadJson || '{}' })
      }).then(function(r) { return r.text(); });
    },

    lanSyncPollRequest: function() {
      if (isVirtualHost() || hasPyApi()) {
        return waitPyApi(2000).then(function(api) { return api.lan_sync_poll_request(); }).catch(function(){ return ''; });
      }
      return fetch('/__api/lan_sync/poll_request', { method: 'POST' })
        .then(function(r) { return r.ok ? r.text() : ''; });
    },

    lanSyncRespondRequest: function(reqId, allow) {
      if (isVirtualHost() || hasPyApi()) {
        return waitPyApi(2000).then(function(api) { return api.lan_sync_respond_request(String(reqId || ''), Boolean(allow)); }).catch(function(){ return false; });
      }
      return fetch('/__api/lan_sync/respond_request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: String(reqId || ''), allow: Boolean(allow) })
      }).then(function(r) { return r.ok; }).catch(function(){ return false; });
    },

    lanSyncPoll: function() {
      if (isVirtualHost() || hasPyApi()) {
        return waitPyApi(2000).then(function(api) { return api.lan_sync_poll(); }).catch(function(){ return ''; });
      }
      return fetch('/__api/lan_sync/poll', { method: 'POST' })
        .then(function(r) { return r.ok ? r.text() : ''; });
    },

    lanSyncStop: function() {
      try {
        if (isVirtualHost() || hasPyApi()) {
          return waitPyApi(2000).then(function(api) { return api.lan_sync_stop(); }).catch(function(){});
        }
        return fetch('/__api/lan_sync/stop', { method: 'POST' }).catch(function(){});
      } catch(e) {}
    },

    lanSyncDiscoverQuick: function(candidates, excludeToken, timeoutMs) {
      return waitPyApi(2000).then(function(api) {
        if (!api || typeof api.lan_sync_discover_quick !== 'function') return '';
        return api.lan_sync_discover_quick(
          JSON.stringify(Array.isArray(candidates) ? candidates : []),
          String(excludeToken || ''),
          Number(timeoutMs) || 450
        );
      }).catch(function() { return ''; });
    },

    lanSyncCancelDiscover: function() {
      try {
        if (isVirtualHost() || hasPyApi()) {
          waitPyApi(2000).then(function(api) {
            if (api && typeof api.lan_sync_cancel_discover === 'function') {
              return api.lan_sync_cancel_discover();
            }
          }).catch(function(){});
        }
      } catch(e) {}
    },

    saveFile: function(filename, content, mimeType) {
      var rawContent = (content == null) ? '' : String(content);
      var isBase64 = /^data:[^;]+;base64,/i.test(rawContent);
      return waitPyApi(3000).then(function(api) {
        if (!api || typeof api.save_file !== 'function') return false;
        return api.save_file(String(filename || 'export.dat'), rawContent, String(mimeType || ''), isBase64);
      }).catch(function() {
        return false;
      });
    },

    lanDownloadOpen: function(url) {
      return waitPyApi(3000).then(function(api) { return api.lan_download_open(String(url || '')); });
    },
    lanDownloadRead: function(token) {
      return waitPyApi(3000).then(function(api) { return api.lan_download_read(String(token || '')); });
    },
    lanDownloadClose: function(token) {
      return waitPyApi(3000).then(function(api) { return api.lan_download_close(String(token || '')); });
    },

    lanHttpRequest: function(method, url, headers, body, timeoutMs, binary) {
      return waitPyApi(3000).then(function(api) {
        if (!api || typeof api.lan_http_request !== 'function') {
          return { ok: false, status: 0, error: 'lan_http_request_unavailable' };
        }
        return api.lan_http_request(
          String(method || 'GET'),
          String(url || ''),
          headers ? JSON.stringify(headers) : '{}',
          body != null ? String(body) : null,
          Number(timeoutMs) || 5000,
          Boolean(binary)
        );
      }).catch(function(err) {
        return { ok: false, status: 0, error: String(err && err.message ? err.message : err) };
      });
    },

    cloudSyncHttpRequest: function(method, url, headers, body, timeoutMs) {
      return waitPyApi(3000).then(function(api) {
        if (!api || typeof api.cloud_sync_http_request !== 'function') {
          return { ok: false, status: 0, error: 'cloud_sync_http_request_unavailable' };
        }
        return api.cloud_sync_http_request(
          String(method || 'POST'),
          String(url || ''),
          headers ? JSON.stringify(headers) : '{}',
          body != null ? String(body) : null,
          Number(timeoutMs) || 15000
        );
      }).catch(function(err) {
        return { ok: false, status: 0, error: String(err && err.message ? err.message : err) };
      });
    },

    webdavHttpRequest: function(method, url, headers, body, timeoutMs) {
      return waitPyApi(3000).then(function(api) {
        if (!api || typeof api.webdav_http_request !== 'function') {
          return { ok: false, status: 0, headers: {}, error: 'webdav_http_request_unavailable' };
        }
        return api.webdav_http_request(
          String(method || 'GET'),
          String(url || ''),
          headers ? JSON.stringify(headers) : '{}',
          body != null ? String(body) : null,
          Number(timeoutMs) || 20000
        );
      }).catch(function(err) {
        return { ok: false, status: 0, headers: {}, error: String(err && err.message ? err.message : err) };
      });
    },

    getAppUpdateInfo: function() {
      return waitPyApi(3000).then(function(api) {
        return api.get_update_info();
      }).catch(function(err) {
        return { ok: false, error: String(err && err.message ? err.message : err) };
      });
    },

    fetchUpdateManifest: function(url) {
      return waitPyApi(3000).then(function(api) {
        return api.fetch_update_manifest(String(url || ''));
      }).catch(function(err) {
        return { ok: false, error: String(err && err.message ? err.message : err) };
      });
    },

    discoverLanUpdateServer: function(port, timeoutMs) {
      return waitPyApi(3000).then(function(api) {
        if (!api || typeof api.discover_lan_update_server !== 'function') {
          return { ok: false, servers: [], error: 'discover_unavailable' };
        }
        return api.discover_lan_update_server(Number(port) || 8777, Number(timeoutMs) || 1200);
      }).catch(function(err) {
        return { ok: false, servers: [], error: String(err && err.message ? err.message : err) };
      });
    },

    pickLocalUpdateFile: function() {
      return waitPyApi(3000).then(function(api) {
        return api.pick_local_update_file();
      }).catch(function(err) {
        return { ok: false, error: String(err && err.message ? err.message : err) };
      });
    },

    inspectUpdateFile: function(filePath) {
      return waitPyApi(3000).then(function(api) {
        return api.inspect_update_file(String(filePath || ''));
      }).catch(function(err) {
        return { ok: false, error: String(err && err.message ? err.message : err) };
      });
    },

    applyLocalUpdateFile: function(filePath) {
      return waitPyApi(3000).then(function(api) {
        return api.apply_local_update_file(String(filePath || ''));
      }).catch(function(err) {
        return { ok: false, error: String(err && err.message ? err.message : err) };
      });
    },

    applyQsupBytesBase64: function(b64, fileName) {
      return waitPyApi(3000).then(function(api) {
        return api.apply_qsup_bytes_b64(String(b64 || ''), String(fileName || 'update.qsup'));
      }).catch(function(err) {
        return { ok: false, error: String(err && err.message ? err.message : err) };
      });
    },

    downloadAndApplyUpdate: function(url, expectedSha256, kind) {
      return waitPyApi(3000).then(function(api) {
        return api.download_and_apply_update(String(url || ''), String(expectedSha256 || ''), String(kind || 'qsup'));
      }).catch(function(err) {
        return { ok: false, error: String(err && err.message ? err.message : err) };
      });
    },

    cancelAppUpdate: function() {
      return waitPyApi(2000).then(function(api) { return api.cancel_app_update(); }).catch(function() { return { ok: false }; });
    },

    getUpdateProgress: function() {
      return waitPyApi(2000).then(function(api) { return api.get_update_progress(); }).catch(function() { return { stage: 'idle' }; });
    },

    relaunchApp: function() {
      return waitPyApi(2000).then(function(api) { return api.relaunch_app(); }).catch(function() { return { ok: false }; });
    },

    rollbackHotUpdate: function() {
      return waitPyApi(2000).then(function(api) { return api.rollback_hot_update(); }).catch(function() { return { ok: false }; });
    },

    confirmUpdateHealthy: function() {
      return waitPyApi(3000).then(function(api) { return api.confirm_update_healthy(); }).catch(function() { return { ok: false }; });
    },

    consumePendingUpdateFile: function() {
      return waitPyApi(3000).then(function(api) { return api.consume_pending_update_file(); }).catch(function() { return ''; });
    }
  };
})();"""
    return (
        tpl.replace('__DEVICE_ID__', json.dumps(device_id))
           .replace('__SAVED_ACT__', saved_act_json)
           .replace('__SHERPA_STATUS__', initial_sherpa_status)
           .replace('__LAN_HINT__', lan_hint_json_str)
           .replace('__VIRTUAL_HOST__', virtual_host)
    )


DEFAULT_SHERPA_STATUS = {
    "ready": True,
    "loading": False,
    "voice": "gaokao_female",
    "loadingVoice": "",
    "loadProgress": 0,
    "engineError": "",
    "voices": [
        {"id": "gaokao_female", "name": "高考标准女声", "builtin": True, "installed": True, "sizeMB": 18, "downloading": False, "progress": 0, "error": ""},
        {"id": "young_female", "name": "年轻美音女声", "builtin": False, "installed": False, "sizeMB": 60, "downloading": False, "progress": 0, "error": ""},
        {"id": "gaokao_male", "name": "高考标准男声", "builtin": False, "installed": False, "sizeMB": 60, "downloading": False, "progress": 0, "error": ""},
        {"id": "uncle_male", "name": "低沉大叔音", "builtin": False, "installed": False, "sizeMB": 60, "downloading": False, "progress": 0, "error": ""}
    ]
}


def _build_placeholder_html(title='刷题壳'):
    """生成轻量自适应系统主题的品牌启动过渡页，消除窗口弹出瞬间的黑屏闪烁。"""
    safe_title = (
        str(title or '刷题壳')
        .replace('&', '&amp;')
        .replace('<', '&lt;')
        .replace('>', '&gt;')
    )
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
:root{{--bg:#f4f7fb;--ink:#0f172a;--sub:#64748b;--card:#ffffff;--ring:rgba(14,106,216,.14);--pri:#0e6ad8}}
@media(prefers-color-scheme:dark){{:root{{--bg:#0b1322;--ink:#f1f5f9;--sub:#94a3b8;--card:#111c33;--ring:rgba(56,189,248,.18);--pri:#38bdf8}}}}
html,body{{margin:0;height:100%;background:var(--bg);color:var(--ink);font-family:"Microsoft YaHei UI",system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;overflow:hidden}}
.box{{display:flex;flex-direction:column;align-items:center;gap:14px;padding:34px 44px;border-radius:24px;background:var(--card);box-shadow:0 18px 48px -20px rgba(0,0,0,.22),0 0 0 1px var(--ring)}}
.badge{{width:56px;height:56px;border-radius:16px;background:linear-gradient(135deg,#0e6ad8,#38bdf8);display:flex;align-items:center;justify-content:center;color:#fff;font-size:26px;font-weight:800;box-shadow:0 10px 24px -10px rgba(14,106,216,.55)}}
.ttl{{font-size:18px;font-weight:700;letter-spacing:.02em}}
.sub{{font-size:12px;color:var(--sub)}}
.bar{{width:140px;height:3px;border-radius:999px;background:var(--ring);overflow:hidden;position:relative}}
.bar::after{{content:"";position:absolute;inset:0;width:45%;border-radius:999px;background:var(--pri);animation:s 1.1s ease-in-out infinite}}
@keyframes s{{0%{{transform:translateX(-110%)}}100%{{transform:translateX(240%)}}}}
</style></head><body><div class="box"><div class="badge">题</div><div class="ttl">{safe_title}</div><div class="sub">正在拉起离线刷题引擎...</div><div class="bar"></div></div></body></html>'''
