# -*- coding: utf-8 -*-
"""旧版 Origin (http://127.0.0.1:28791) 至虚拟域名 (https://app.quizshell.local) 的无损数据迁移模块。"""

import base64
import json
import os
import threading
import time

from desktop import _resolve_app_attr

VIRTUAL_ORIGIN = 'https://app.quizshell.local'
_MIGRATION_WRITE_LOCK = threading.Lock()


def _get_storage_dir(storage_dir=None):
    if storage_dir:
        return storage_dir
    return _resolve_app_attr('STORAGE_DIR', os.path.join(os.environ.get('LOCALAPPDATA', os.path.expanduser('~')), 'QuizShell'))


def _has_legacy_idb_data(storage_dir=None):
    """检测旧版 http://127.0.0.1:28791 对应的 IndexedDB 目录是否存在且非空。"""
    base_dir = _get_storage_dir(storage_dir)
    idb_dir = os.path.join(base_dir, 'webview_profile', 'EBWebView', 'Default', 'IndexedDB')
    if not os.path.isdir(idb_dir):
        return False
    try:
        for name in os.listdir(idb_dir):
            if name.startswith('http_127.0.0.1_') and 'indexeddb' in name.lower():
                full_p = os.path.join(idb_dir, name)
                if os.path.isdir(full_p):
                    try:
                        with os.scandir(full_p) as it:
                            if any(it):
                                return True
                    except Exception:
                        return True
    except Exception:
        pass
    return False


def detect_migration_needed(storage_dir=None):
    """判定是否需要执行从 http://127.0.0.1:28791 到 https://app.quizshell.local 的无损数据迁移。"""
    base_dir = _get_storage_dir(storage_dir)
    flag_path = os.path.join(base_dir, 'origin_migrated_v1.json')
    meta_path = os.path.join(base_dir, 'origin_migration_staging', 'migration_meta.json')
    if os.path.exists(flag_path):
        try:
            with open(flag_path, 'r', encoding='utf-8') as f:
                flag = json.load(f)
            if isinstance(flag, dict) and flag.get('done') is True:
                return False
        except Exception:
            pass

    if os.path.exists(meta_path):
        try:
            with open(meta_path, 'r', encoding='utf-8') as f:
                meta = json.load(f)
            if isinstance(meta, dict) and meta.get('complete') is True:
                return False
        except Exception:
            pass

    eb_default = os.path.join(base_dir, 'webview_profile', 'EBWebView', 'Default')
    idb_dir = os.path.join(eb_default, 'IndexedDB')
    ls_dir = os.path.join(eb_default, 'Local Storage', 'leveldb')
    has_legacy_idb = False
    if os.path.isdir(idb_dir):
        try:
            for name in os.listdir(idb_dir):
                if name.startswith('http_127.0.0.1_') and 'indexeddb' in name.lower():
                    has_legacy_idb = True
                    break
        except Exception:
            pass
    has_legacy_ls = os.path.isdir(ls_dir)
    if not has_legacy_idb and not has_legacy_ls:
        mark_migration_done_state({'mode': 'fresh_install'}, storage_dir=base_dir)
        return False
    return True


def has_staged_migration_bundle(storage_dir=None):
    """检查是否存在已完成导出、待目标 Origin 导入还原的迁移暂存包。"""
    base_dir = _get_storage_dir(storage_dir)
    meta_path = os.path.join(base_dir, 'origin_migration_staging', 'migration_meta.json')
    if not os.path.exists(meta_path):
        return False
    try:
        with open(meta_path, 'r', encoding='utf-8') as f:
            meta = json.load(f)
        return bool(isinstance(meta, dict) and meta.get('complete') is True)
    except Exception:
        return False


def mark_migration_done_state(stats=None, storage_dir=None):
    """写入迁移完成标记并清理大型临时暂存文件。"""
    base_dir = _get_storage_dir(storage_dir)
    os.makedirs(base_dir, exist_ok=True)
    flag_path = os.path.join(base_dir, 'origin_migrated_v1.json')
    staging_dir = os.path.join(base_dir, 'origin_migration_staging')
    payload = {
        'done': True,
        'targetOrigin': _resolve_app_attr('VIRTUAL_ORIGIN', VIRTUAL_ORIGIN),
        'ts': int(time.time() * 1000),
        'stats': stats or {}
    }
    tmp = flag_path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    os.replace(tmp, flag_path)
    for fn in ('migration_items.ndjson', 'migration_items.ndjson.tmp', 'migration_meta.json'):
        fp = os.path.join(staging_dir, fn)
        if os.path.exists(fp):
            try:
                os.remove(fp)
            except Exception:
                pass
    retry_path = os.path.join(base_dir, 'origin_migration_retry.json')
    if os.path.exists(retry_path):
        try:
            os.remove(retry_path)
        except Exception:
            pass
    return True


def reset_migration_staging_state(storage_dir=None, max_retries=3):
    """当迁移导出为空或校验失败时重置暂存包，解除死锁以便下次启动重导；超限后安全收口避免无限死循环。"""
    base_dir = _get_storage_dir(storage_dir)
    staging_dir = os.path.join(base_dir, 'origin_migration_staging')
    retry_path = os.path.join(base_dir, 'origin_migration_retry.json')
    with _MIGRATION_WRITE_LOCK:
        for fn in ('migration_items.ndjson', 'migration_items.ndjson.tmp', 'migration_meta.json'):
            fp = os.path.join(staging_dir, fn)
            if os.path.exists(fp):
                try:
                    os.remove(fp)
                except Exception:
                    pass
        attempts = 0
        if os.path.exists(retry_path):
            try:
                with open(retry_path, 'r', encoding='utf-8') as f:
                    attempts = int((json.load(f) or {}).get('attempts') or 0)
            except Exception:
                attempts = 0
        attempts += 1
        os.makedirs(base_dir, exist_ok=True)
        tmp_r = retry_path + '.tmp'
        with open(tmp_r, 'w', encoding='utf-8') as f:
            json.dump({'attempts': attempts, 'ts': int(time.time() * 1000)}, f)
        os.replace(tmp_r, retry_path)
        aborted = False
        if attempts >= max_retries:
            aborted = True
            mark_migration_done_state({'mode': 'aborted_empty_after_retries', 'attempts': attempts}, storage_dir=base_dir)
    return {'reset': True, 'attempts': attempts, 'aborted': aborted}


def begin_migration_staging(meta_json_str, storage_dir=None):
    """初始化分片迁移暂存目录（流式 NDJSON，支持百兆图文题库低内存转储）。"""
    base_dir = _get_storage_dir(storage_dir)
    staging_dir = os.path.join(base_dir, 'origin_migration_staging')
    lines_tmp = os.path.join(staging_dir, 'migration_items.ndjson.tmp')
    meta_path = os.path.join(staging_dir, 'migration_meta.json')
    with _MIGRATION_WRITE_LOCK:
        os.makedirs(staging_dir, exist_ok=True)
        meta = json.loads(meta_json_str) if isinstance(meta_json_str, str) else (meta_json_str or {})
        meta['complete'] = False
        with open(lines_tmp, 'w', encoding='utf-8'):
            pass
        tmp_m = meta_path + '.tmp'
        with open(tmp_m, 'w', encoding='utf-8') as f:
            json.dump(meta, f, ensure_ascii=False)
        os.replace(tmp_m, meta_path)
    return True


def append_migration_staging_lines(lines_json_str, storage_dir=None):
    """向暂存 NDJSON 追加一批迁移条目（每条为单行 JSON）。"""
    base_dir = _get_storage_dir(storage_dir)
    staging_dir = os.path.join(base_dir, 'origin_migration_staging')
    lines_tmp = os.path.join(staging_dir, 'migration_items.ndjson.tmp')
    items = json.loads(lines_json_str) if isinstance(lines_json_str, str) else lines_json_str
    if not isinstance(items, list):
        items = [items]
    with _MIGRATION_WRITE_LOCK:
        os.makedirs(staging_dir, exist_ok=True)
        with open(lines_tmp, 'a', encoding='utf-8') as f:
            for item in items:
                f.write(json.dumps(item, ensure_ascii=False) + '\n')
    return len(items)


def append_migration_staging_fragment(text, storage_dir=None):
    """追加大记录的有序文本分片；仅 finish 校验通过后才发布完整 NDJSON。"""
    if not isinstance(text, str) or len(text) > 512 * 1024:
        raise ValueError('invalid migration fragment')
    base_dir = _get_storage_dir(storage_dir)
    staging_dir = os.path.join(base_dir, 'origin_migration_staging')
    with _MIGRATION_WRITE_LOCK:
        with open(os.path.join(staging_dir, 'migration_meta.json'), encoding='utf-8') as f:
            if json.load(f).get('complete') is not False:
                raise ValueError('migration export is not active')
        with open(os.path.join(staging_dir, 'migration_items.ndjson.tmp'), 'a', encoding='utf-8') as f:
            f.write(text)
    return len(text)


def finish_migration_staging(summary_json_str, storage_dir=None):
    """封口提交迁移暂存包，准备切入 https://app.quizshell.local 还原。"""
    base_dir = _get_storage_dir(storage_dir)
    staging_dir = os.path.join(base_dir, 'origin_migration_staging')
    lines_tmp = os.path.join(staging_dir, 'migration_items.ndjson.tmp')
    lines_final = os.path.join(staging_dir, 'migration_items.ndjson')
    meta_path = os.path.join(staging_dir, 'migration_meta.json')
    summary = json.loads(summary_json_str) if isinstance(summary_json_str, str) else (summary_json_str or {})
    with _MIGRATION_WRITE_LOCK:
        os.makedirs(staging_dir, exist_ok=True)
        if not os.path.exists(lines_tmp):
            with open(lines_tmp, 'w', encoding='utf-8'):
                pass
        if 'totalLines' in summary:
            line_count = 0
            with open(lines_tmp, 'rb') as f:
                for line in f:
                    if not line.endswith(b'\n'):
                        raise ValueError('incomplete migration record')
                    line_count += 1
            if line_count != int(summary['totalLines']):
                raise ValueError('migration record count mismatch')
        os.replace(lines_tmp, lines_final)
        summary['complete'] = True
        summary['ts'] = int(time.time() * 1000)
        tmp_m = meta_path + '.tmp'
        with open(tmp_m, 'w', encoding='utf-8') as f:
            json.dump(summary, f, ensure_ascii=False)
        os.replace(tmp_m, meta_path)
    return summary


def save_migration_bundle_single(bundle_json_str, storage_dir=None):
    """一次性写入完整迁移包（小库及单测便捷入口，内部仍存为标准暂存格式）。"""
    bundle = json.loads(bundle_json_str) if isinstance(bundle_json_str, str) else bundle_json_str
    if not isinstance(bundle, dict):
        raise ValueError('migration bundle must be JSON object')
    ls_obj = bundle.get('localStorage') or {}
    stores = bundle.get('idbStores') or []
    begin_migration_staging({
        'dbVersion': int(bundle.get('dbVersion') or 4),
        'storesMeta': [
            {
                'name': s.get('name'),
                'keyPath': s.get('keyPath'),
                'autoIncrement': bool(s.get('autoIncrement')),
                'indexes': s.get('indexes') or [],
                'count': len(s.get('records') or [])
            }
            for s in stores if isinstance(s, dict) and s.get('name')
        ],
        'lsCount': len(ls_obj)
    }, storage_dir=storage_dir)
    lines = []
    for k, v in ls_obj.items():
        lines.append({'kind': 'ls', 'key': str(k), 'value': str(v)})
    for s in stores:
        if not isinstance(s, dict) or not s.get('name'):
            continue
        for rec in (s.get('records') or []):
            lines.append({
                'kind': 'idb',
                'store': s['name'],
                'hasOutOfLineKey': bool(rec.get('hasOutOfLineKey')),
                'key': rec.get('key'),
                'value': rec.get('value')
            })
    if lines:
        append_migration_staging_lines(lines, storage_dir=storage_dir)
    return finish_migration_staging({
        'dbVersion': int(bundle.get('dbVersion') or 4),
        'storesMeta': [
            {
                'name': s.get('name'),
                'keyPath': s.get('keyPath'),
                'autoIncrement': bool(s.get('autoIncrement')),
                'indexes': s.get('indexes') or [],
                'count': len(s.get('records') or [])
            }
            for s in stores if isinstance(s, dict) and s.get('name')
        ],
        'lsCount': len(ls_obj),
        'totalLines': len(lines)
    }, storage_dir=storage_dir)


def read_migration_chunk_lines(offset=0, limit=100, storage_dir=None):
    """按行分批读取迁移暂存记录，避免百兆反序列化峰值。"""
    base_dir = _get_storage_dir(storage_dir)
    lines_final = os.path.join(base_dir, 'origin_migration_staging', 'migration_items.ndjson')
    if not os.path.exists(lines_final):
        return {'items': [], 'nextOffset': offset, 'eof': True}
    off = max(0, int(offset))
    lim = max(1, min(1000, int(limit)))
    out = []
    eof = True
    idx = 0
    with open(lines_final, 'r', encoding='utf-8') as f:
        for line in f:
            if idx < off:
                idx += 1
                continue
            if len(out) >= lim:
                eof = False
                break
            s = line.strip()
            if s:
                out.append(json.loads(s))
            idx += 1
    return {'items': out, 'nextOffset': idx, 'eof': eof}


def read_migration_text_chunk(offset=0, limit=256 * 1024, storage_dir=None):
    """按字节读取暂存包，避免单条大题库经原生桥一次复制上百 MB。"""
    path = os.path.join(_get_storage_dir(storage_dir), 'origin_migration_staging', 'migration_items.ndjson')
    off = max(0, int(offset))
    size = max(1, min(256 * 1024, int(limit)))
    with open(path, 'rb') as f:
        f.seek(off)
        raw = f.read(size)
    return {'b64': base64.b64encode(raw).decode('ascii'), 'nextOffset': off + len(raw), 'eof': len(raw) < size}


MIGRATION_EXPORT_HTML = r"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>QuizShell 数据无损迁移</title>
<style>
  body { margin:0; font-family:"Microsoft YaHei UI",system-ui,sans-serif; background:#0f172a; color:#f8fafc; display:flex; align-items:center; justify-content:center; height:100vh; }
  .card { width:440px; max-width:90vw; padding:28px; border-radius:16px; background:#1e293b; border:1px solid #334155; box-shadow:0 20px 50px rgba(0,0,0,0.4); }
  h2 { margin:0 0 8px; font-size:18px; }
  p { margin:0 0 16px; font-size:13px; color:#94a3b8; line-height:1.6; }
  .bar { height:8px; background:#0f172a; border-radius:999px; overflow:hidden; margin-bottom:10px; }
  .fill { height:100%; width:8%; background:#3b82f6; transition:width .25s ease; }
  #msg { font-size:12px; color:#cbd5e1; }
  #actions { margin-top:16px; display:flex; gap:12px; }
  #actions[hidden] { display:none; }
  button { padding:8px 14px; border:0; border-radius:8px; cursor:pointer; }
</style>
</head>
<body>
<div class="card">
  <h2>正在无损迁移本地题库与进度</h2>
  <p>正在将旧版端口域（127.0.0.1）中的学习记录、题库与原图安全迁移至独立虚拟域名（https://app.quizshell.local），全程自动完成，请勿关闭窗口。</p>
  <div class="bar"><div id="fill" class="fill"></div></div>
  <div id="msg">正在扫描旧版数据库…</div>
  <div id="actions" hidden><button id="retry">重新迁移</button><button id="legacy">进入旧版题库</button></div>
</div>
<script>
(async function() {
  var msgEl = document.getElementById('msg');
  var fillEl = document.getElementById('fill');
  var db = null;
  var encodeSteps = 0;
  document.getElementById('retry').onclick = function() { window.location.reload(); };
  document.getElementById('legacy').onclick = function() { window.location.replace('/index.html'); };
  function timed(promise, label) {
    return new Promise(function(resolve, reject) {
      var timer = setTimeout(function() { reject(new Error(label + '超时，请重试')); }, 30000);
      Promise.resolve(promise).then(function(v) { clearTimeout(timer); resolve(v); }, function(e) { clearTimeout(timer); reject(e); });
    });
  }
  function setProg(pct, text) {
    if (fillEl) fillEl.style.width = Math.max(5, Math.min(100, pct)) + '%';
    if (msgEl) msgEl.textContent = text;
  }
  function u8ToB64(u8) {
    var out = '';
    var chunk = 8192;
    for (var i = 0; i < u8.length; i += chunk) {
      out += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
    }
    return btoa(out);
  }
  async function encodeVal(v) {
    if (v === null || v === undefined || typeof v !== 'object') return v;
    if (++encodeSteps % 2000 === 0) await new Promise(function(r) { setTimeout(r, 0); });
    if (typeof Blob !== 'undefined' && v instanceof Blob) {
      var ab = await timed(v.arrayBuffer(), '读取题库图片');
      return { __qsBin: 'blob', type: v.type || '', b64: u8ToB64(new Uint8Array(ab)) };
    }
    if (v instanceof ArrayBuffer) {
      return { __qsBin: 'ab', b64: u8ToB64(new Uint8Array(v)) };
    }
    if (ArrayBuffer.isView(v)) {
      return { __qsBin: 'u8', ctor: (v.constructor && v.constructor.name) || 'Uint8Array', b64: u8ToB64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
    }
    if (v instanceof Date) {
      return { __qsBin: 'date', ms: v.getTime() };
    }
    if (Array.isArray(v)) {
      var arr = [];
      for (var i = 0; i < v.length; i++) arr.push(await encodeVal(v[i]));
      return arr;
    }
    var obj = {};
    var keys = Object.keys(v);
    for (var k = 0; k < keys.length; k++) {
      obj[keys[k]] = await encodeVal(v[keys[k]]);
    }
    return obj;
  }
  async function postJson(url, obj) {
    var controller = new AbortController();
    var timer = setTimeout(function() { controller.abort(); }, 30000);
    try {
    var r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(obj),
      signal: controller.signal
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var result = await r.json();
    if (!result.ok) throw new Error(result.error || '迁移写入失败');
    return result;
    } finally { clearTimeout(timer); }
  }
  try {
    var MAX_BATCH_BYTES = 4 * 1024 * 1024;
    var MAX_BATCH_ITEMS = 40;
    var batch = [];
    var batchBytes = 0;
    var totalSent = 0;
    async function flushBatch() {
      if (!batch.length) return;
      await postJson('/__api/migration/append', { items: batch });
      totalSent += batch.length;
      batch = [];
      batchBytes = 0;
    }
    async function pushBatchItem(item) {
      var itemStr = JSON.stringify(item);
      var itemBytes = itemStr ? itemStr.length * 2 : 0;
      if (itemBytes > MAX_BATCH_BYTES) {
        await flushBatch();
        var wire = itemStr + '\n';
        for (var pos = 0; pos < wire.length;) {
          var end = Math.min(pos + 256 * 1024, wire.length);
          var tail = wire.charCodeAt(end - 1);
          if (end < wire.length && tail >= 0xD800 && tail <= 0xDBFF) end--;
          var pct = storeNames ? 25 + Math.round((si / Math.max(1, storeNames.length)) * 60) : 18;
          setProg(pct, '正在迁移' + (sName ? '库表 ' + sName : '本地配置') + '，大记录 ' + Math.round(end / wire.length * 100) + '%');
          await postJson('/__api/migration/append_chunk', { text: wire.slice(pos, end) });
          pos = end;
        }
        totalSent++;
        return;
      }
      if (batch.length > 0 && (batch.length >= MAX_BATCH_ITEMS || batchBytes + itemBytes > MAX_BATCH_BYTES)) {
        await flushBatch();
      }
      batch.push(item);
      batchBytes += itemBytes;
      if (batch.length >= MAX_BATCH_ITEMS || batchBytes >= MAX_BATCH_BYTES) {
        await flushBatch();
      }
    }
    var lsKeys = [];
    for (var i = 0; i < localStorage.length; i++) {
      var lk = localStorage.key(i);
      if (lk != null) lsKeys.push(lk);
    }
    await postJson('/__api/migration/begin', { lsCount: lsKeys.length });
    setProg(18, '正在导出本地配置与缓存（' + lsKeys.length + ' 项）…');
    for (var j = 0; j < lsKeys.length; j++) {
      await pushBatchItem({ kind: 'ls', key: lsKeys[j], value: localStorage.getItem(lsKeys[j]) });
    }
    await flushBatch();

    var hasDb = true;
    if (typeof indexedDB.databases === 'function') {
      try {
        var dbs = await timed(indexedDB.databases(), '扫描数据库');
        hasDb = dbs.some(function(d) { return d && d.name === 'quizshell_db'; });
      } catch (e) {}
    }
    var storesMeta = [];
    var dbVersion = 4;
    if (hasDb) {
      db = await timed(new Promise(function(resolve, reject) {
        var req = indexedDB.open('quizshell_db');
        req.onsuccess = function() { resolve(req.result); };
        req.onerror = function() { reject(req.error || new Error('open failed')); };
        req.onblocked = function() { reject(new Error('旧题库被其他窗口占用，请关闭其他窗口后重试')); };
      }), '打开旧题库');
      dbVersion = db.version || 4;
      var storeNames = Array.prototype.slice.call(db.objectStoreNames || []);
      for (var si = 0; si < storeNames.length; si++) {
        var sName = storeNames[si];
        setProg(25 + Math.round((si / Math.max(1, storeNames.length)) * 60), '正在迁移库表 ' + sName + '…');
        var txMeta = db.transaction(sName, 'readonly');
        var stMeta = txMeta.objectStore(sName);
        var idxList = [];
        for (var ii = 0; ii < stMeta.indexNames.length; ii++) {
          var idxObj = stMeta.index(stMeta.indexNames[ii]);
          idxList.push({
            name: idxObj.name,
            keyPath: idxObj.keyPath,
            unique: Boolean(idxObj.unique),
            multiEntry: Boolean(idxObj.multiEntry)
          });
        }
        var hasOutOfLineKey = stMeta.keyPath == null;
        var metaItem = {
          name: sName,
          keyPath: stMeta.keyPath,
          autoIncrement: Boolean(stMeta.autoIncrement),
          indexes: idxList,
          count: 0
        };
        storesMeta.push(metaItem);

        var lastCursorKey = null;
        var hasLastKey = false;
        while (true) {
        var pageRows = await timed(new Promise(function(resolve, reject) {
            var list = [];
            var tx = db.transaction(sName, 'readonly');
            var st = tx.objectStore(sName);
            var range = (hasLastKey && typeof IDBKeyRange !== 'undefined') ? IDBKeyRange.lowerBound(lastCursorKey, true) : null;
            var req = range ? st.openCursor(range) : st.openCursor();
            req.onsuccess = function(ev) {
              try {
              var c = ev.target.result;
              if (!c) { resolve(list); return; }
              list.push({ key: c.key, value: c.value });
              if (list.length >= 1) {
                resolve(list);
                return;
              }
              c.continue();
              } catch (e) { reject(e); }
            };
            req.onerror = function() { reject(req.error); };
            tx.onabort = function() { reject(tx.error || new Error('旧题库读取中断')); };
          }), '读取库表 ' + sName);
          if (!pageRows.length) break;
          hasLastKey = true;
          lastCursorKey = pageRows[pageRows.length - 1].key;
          metaItem.count += pageRows.length;
          for (var ri = 0; ri < pageRows.length; ri++) {
            var row = pageRows[ri];
            var encVal = await encodeVal(row.value);
            var encKey = hasOutOfLineKey ? await encodeVal(row.key) : undefined;
            await pushBatchItem({
              kind: 'idb',
              store: sName,
              hasOutOfLineKey: hasOutOfLineKey,
              key: encKey,
              value: encVal
            });
          }
          setProg(25 + Math.round((si / Math.max(1, storeNames.length)) * 60), '正在迁移库表 ' + sName + '，已导出 ' + metaItem.count + ' 条');
        }
        await flushBatch();
      }
      try { db.close(); } catch (e) {}
    }
    setProg(92, '正在封口校验迁移数据包…');
    await postJson('/__api/migration/finish', {
      dbVersion: dbVersion,
      lsCount: lsKeys.length,
      storesMeta: storesMeta,
      totalLines: totalSent
    });
    setProg(100, '导出完成，正在切换至独立安全运行域…');
    window.location.replace('https://app.quizshell.local/index.html?__migrate=1');
  } catch (err) {
    setProg(5, '迁移未完成，旧题库仍保留。可重新迁移或进入旧版题库。原因：' + (err && err.message ? err.message : err));
    document.getElementById('actions').hidden = false;
  } finally { if (db) { try { db.close(); } catch (_) {} } }
})();
</script>
</body>
</html>"""
