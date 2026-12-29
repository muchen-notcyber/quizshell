# -*- coding: utf-8 -*-
"""
刷题壳 · Windows 桌面端安全中枢 (Desktop Security)
------------------------------------------------------------------
单一职责安全模块，供 desktop_app.py 与 desktop_updater.py 复用：
1. Ed25519 非对称签名校验（离线激活码 QZ2-... 与 .qsup 热更新包验签）
2. 选项 A 老用户平滑兼容：信任历史已落盘的 m=='offline' 记录，严禁新伪造写入
3. www/*.enc (QZE1 + IV + AES-128-CBC) 内存实时解密读取（与 encrypt_www.js 对齐）
4. 多租户 QZBK v4 派生密钥（必须通过原生激活门禁后方可执行派生）
"""

import base64
import ctypes
import gzip
import hashlib
import hmac
import json
import os
import re
import sys
from datetime import datetime


QZ2_PATTERN = re.compile(r"QZ2-(?:(\d{8})-)?([A-Za-z0-9_-]{86})(?![A-Za-z0-9_-])")
PROTECTED_BUILTIN_FILES = {"activation.js", "security_crypto.js", "brand.config.json"}
QZE1_MAGIC = b"QZE1"
QZE2_MAGIC = b"QZE2"
_EVP_PKEY_ED25519 = 1087
_LIBCRYPTO_HANDLE = None
_LIBCRYPTO_LOADED = False


def _load_libcrypto():
    """加载 Python 运行时自带的 OpenSSL libcrypto-3.dll（避免打包 3.9MB cryptography Rust 依赖）。"""
    global _LIBCRYPTO_HANDLE, _LIBCRYPTO_LOADED
    if _LIBCRYPTO_LOADED:
        return _LIBCRYPTO_HANDLE
    _LIBCRYPTO_LOADED = True
    if sys.platform != "win32":
        return None
    py_dir = os.path.dirname(sys.executable)
    candidates = []
    meipass = getattr(sys, "_MEIPASS", "")
    if meipass:
        candidates.append(os.path.join(meipass, "libcrypto-3.dll"))
    candidates.extend([
        os.path.join(py_dir, "DLLs", "libcrypto-3.dll"),
        os.path.join(py_dir, "libcrypto-3.dll"),
        "libcrypto-3.dll",
        "libcrypto-3-x64.dll",
    ])
    for cand in candidates:
        try:
            if os.sep in cand and not os.path.isfile(cand):
                continue
            lib = ctypes.CDLL(cand)
            if not (hasattr(lib, "EVP_PKEY_new_raw_public_key") and hasattr(lib, "EVP_aes_128_cbc")):
                continue
            lib.EVP_PKEY_new_raw_public_key.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t]
            lib.EVP_PKEY_new_raw_public_key.restype = ctypes.c_void_p
            lib.EVP_PKEY_free.argtypes = [ctypes.c_void_p]
            lib.EVP_MD_CTX_new.argtypes = []
            lib.EVP_MD_CTX_new.restype = ctypes.c_void_p
            lib.EVP_MD_CTX_free.argtypes = [ctypes.c_void_p]
            lib.EVP_DigestVerifyInit.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p]
            lib.EVP_DigestVerifyInit.restype = ctypes.c_int
            lib.EVP_DigestVerify.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t, ctypes.c_char_p, ctypes.c_size_t]
            lib.EVP_DigestVerify.restype = ctypes.c_int
            lib.EVP_CIPHER_CTX_new.argtypes = []
            lib.EVP_CIPHER_CTX_new.restype = ctypes.c_void_p
            lib.EVP_CIPHER_CTX_free.argtypes = [ctypes.c_void_p]
            lib.EVP_aes_128_cbc.argtypes = []
            lib.EVP_aes_128_cbc.restype = ctypes.c_void_p
            lib.EVP_DecryptInit_ex.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p]
            lib.EVP_DecryptInit_ex.restype = ctypes.c_int
            lib.EVP_DecryptUpdate.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.POINTER(ctypes.c_int), ctypes.c_char_p, ctypes.c_int]
            lib.EVP_DecryptUpdate.restype = ctypes.c_int
            lib.EVP_DecryptFinal_ex.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.POINTER(ctypes.c_int)]
            lib.EVP_DecryptFinal_ex.restype = ctypes.c_int
            _LIBCRYPTO_HANDLE = lib
            return lib
        except OSError:
            continue
    return None

MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".txt": "text/plain; charset=utf-8",
}


def load_embedded_keys():
    """加载构建期注入的 desktop_keys 模块（开发态无此文件时安全回落空字典）。"""
    try:
        import desktop_keys  # type: ignore
        return {
            "asset_half_a": getattr(desktop_keys, "ASSET_HALF_A", b""),
            "asset_half_b": getattr(desktop_keys, "ASSET_HALF_B", b""),
            "offline_pubkey_hex": str(getattr(desktop_keys, "OFFLINE_PUBKEY_HEX", "") or "").strip().lower(),
            "update_pubkey_hex": str(getattr(desktop_keys, "UPDATE_PUBKEY_HEX", "") or "").strip().lower(),
            "tenant_id": str(getattr(desktop_keys, "TENANT_ID", "") or "").strip(),
            "tenant_half_a": getattr(desktop_keys, "TENANT_HALF_A", b""),
            "tenant_half_b": getattr(desktop_keys, "TENANT_HALF_B", b""),
        }
    except Exception:
        return {
            "asset_half_a": b"",
            "asset_half_b": b"",
            "offline_pubkey_hex": "",
            "update_pubkey_hex": "",
            "tenant_id": "",
            "tenant_half_a": b"",
            "tenant_half_b": b"",
        }


def _decode_b64url(b64u_str):
    s = str(b64u_str or "").strip().replace("-", "+").replace("_", "/")
    rem = len(s) % 4
    if rem == 2:
        s += "=="
    elif rem == 3:
        s += "="
    elif rem == 1:
        raise ValueError("invalid base64url length")
    return base64.b64decode(s)


def verify_ed25519(pubkey_hex, message_bytes, sig_str):
    """使用 64 位 hex Ed25519 公钥验证原始字节签名（支持 128 位 hex 或 Base64Url 签名）。"""
    clean_pub = str(pubkey_hex or "").strip()
    if not re.fullmatch(r"[0-9a-fA-F]{64}", clean_pub):
        return False
    clean_sig = str(sig_str or "").strip()
    if not clean_sig:
        return False
    try:
        pub_bytes = bytes.fromhex(clean_pub)
        if re.fullmatch(r"[0-9a-fA-F]{128}", clean_sig):
            sig_bytes = bytes.fromhex(clean_sig)
        else:
            sig_bytes = _decode_b64url(clean_sig)
        if len(sig_bytes) != 64:
            return False
        msg = bytes(message_bytes or b"")
        lib = _load_libcrypto()
        if lib is not None:
            pkey = lib.EVP_PKEY_new_raw_public_key(_EVP_PKEY_ED25519, None, pub_bytes, len(pub_bytes))
            if not pkey:
                return False
            ctx = lib.EVP_MD_CTX_new()
            try:
                if not ctx:
                    return False
                if lib.EVP_DigestVerifyInit(ctx, None, None, None, pkey) != 1:
                    return False
                return lib.EVP_DigestVerify(ctx, sig_bytes, len(sig_bytes), msg, len(msg)) == 1
            finally:
                if ctx:
                    lib.EVP_MD_CTX_free(ctx)
                lib.EVP_PKEY_free(pkey)
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
        pub_key = Ed25519PublicKey.from_public_bytes(pub_bytes)
        pub_key.verify(sig_bytes, msg)
        return True
    except Exception:
        return False


def verify_qsup_manifest(manifest_bytes, sig_text, pubkey_hex=""):
    """校验 .qsup 热更新包内 update_manifest.json 的 Ed25519 数字签名。"""
    resolved_pub = str(pubkey_hex or "").strip().lower() or load_embedded_keys()["update_pubkey_hex"]
    if not resolved_pub:
        return True, ""
    if not manifest_bytes:
        return False, "热更新包缺少清单内容"
    sig_clean = str(sig_text or "").strip()
    if not sig_clean:
        return False, "热更新包缺少数字签名 (update_manifest.sig)，已拦截安装"
    if not verify_ed25519(resolved_pub, manifest_bytes, sig_clean):
        return False, "热更新包数字签名校验失败（非官方签发或文件已被篡改）"
    return True, ""


def normalize_short_device(device_id):
    """规范化设备码为纯大写字母数字短码（最长 16 位）。"""
    s = re.sub(r"^(?:AND:|DEV:)", "", str(device_id or "").strip(), flags=re.IGNORECASE)
    s = re.sub(r"[^A-Z0-9]", "", s.upper())
    return s[:16]


def same_device(a, b):
    """比对两个设备标识是否指向同一台设备。"""
    sa = str(a or "").strip().upper()
    sb = str(b or "").strip().upper()
    if not sa or not sb:
        return False
    if sa == sb:
        return True
    da = normalize_short_device(sa)
    db = normalize_short_device(sb)
    return bool(da and da == db)


def build_activation_message(device_id, tenant_id="", exp_str="0"):
    """构造与所有端逐字节一致的 QZACT2 签名原文。"""
    dev = normalize_short_device(device_id)
    tid = str(tenant_id or "").strip()
    exp = str(exp_str or "0").strip() or "0"
    return f"QZACT2|{dev}|{tid}|{exp}".encode("utf-8")


def is_exp_valid(exp_str):
    """校验激活码到期日期（'0' 表示永久有效）。"""
    exp = str(exp_str or "0").strip()
    if not exp or exp == "0":
        return True
    if not re.fullmatch(r"\d{8}", exp):
        return False
    today = datetime.now().strftime("%Y%m%d")
    return today <= exp


def parse_ed25519_activation_code(raw_text):
    """从用户输入文本中提取 QZ2-... Ed25519 激活码。"""
    m = QZ2_PATTERN.search(str(raw_text or "").strip())
    if not m:
        return None
    exp = m.group(1) or "0"
    sig_b64u = m.group(2)
    try:
        if len(_decode_b64url(sig_b64u)) != 64:
            return None
    except Exception:
        return None
    norm_code = f"QZ2-{exp}-{sig_b64u}" if exp != "0" else f"QZ2-{sig_b64u}"
    return {"exp": exp, "sig_b64u": sig_b64u, "normalized_code": norm_code}


def verify_offline_activation_code(device_id, raw_code, pubkey_hex="", tenant_id=None):
    """验证离线 Ed25519 激活码并返回标准校验结果字典。"""
    keys = load_embedded_keys()
    pub = str(pubkey_hex or "").strip().lower() or keys["offline_pubkey_hex"]
    tid = keys["tenant_id"] if tenant_id is None else str(tenant_id or "").strip()
    if not pub:
        return {"ok": False, "error": "当前版本未启用离线门禁"}
    parsed = parse_ed25519_activation_code(raw_code)
    if not parsed:
        return {"ok": False, "error": "激活码格式不正确，请完整复制 QZ2- 开头的激活码"}
    if not is_exp_valid(parsed["exp"]):
        return {"ok": False, "error": f"该激活码已过有效期（{parsed['exp']}），请联系出题方续期"}
    msg = build_activation_message(device_id, tid, parsed["exp"])
    if not verify_ed25519(pub, msg, parsed["sig_b64u"]):
        return {"ok": False, "error": "激活码无效或与本机设备码不匹配，请核对后重试"}
    code_sha = hashlib.sha256(parsed["normalized_code"].encode("utf-8")).hexdigest().lower()
    return {
        "ok": True,
        "state": {
            "m": "ed25519",
            "d": normalize_short_device(device_id),
            "sig": parsed["sig_b64u"],
            "exp": parsed["exp"],
            "h": code_sha,
            "t": int(datetime.now().timestamp() * 1000),
        },
    }


def is_desktop_activated(storage_dir, device_id, pubkey_hex="", tenant_id=None):
    """校验桌面端是否已激活（兼容选项 A 升级前已存在的老用户 offline 记录）。"""
    keys = load_embedded_keys()
    pub = str(pubkey_hex or "").strip().lower() or keys["offline_pubkey_hex"]
    tid = keys["tenant_id"] if tenant_id is None else str(tenant_id or "").strip()
    if not pub:
        return True
    act_file = os.path.join(storage_dir, "activation_state.json")
    if not os.path.isfile(act_file):
        return False
    try:
        with open(act_file, "r", encoding="utf-8") as f:
            obj = json.load(f)
        if not isinstance(obj, dict):
            return False
        mode = str(obj.get("m") or "")
        saved_dev = str(obj.get("d") or "")
        if not same_device(saved_dev, device_id):
            return False
        if mode == "ed25519":
            sig = str(obj.get("sig") or "").strip()
            exp = str(obj.get("exp") or "0").strip()
            if not sig or not is_exp_valid(exp):
                return False
            msg = build_activation_message(device_id, tid, exp)
            return verify_ed25519(pub, msg, sig)
        # 选项 A：仅信任升级前已落盘在本地私有目录的历史记录
        if mode == "offline":
            h = str(obj.get("h") or "").strip()
            ts = int(obj.get("t") or 0)
            return bool(re.fullmatch(r"[0-9a-fA-F]{64}", h) and ts > 0)
        return False
    except Exception:
        return False


def can_save_activation_state(raw_text, device_id, pubkey_hex="", tenant_id=None):
    """写盘门禁：严禁通过前端桥新写入未验签的 m=='offline' 伪造状态。"""
    text = str(raw_text or "").strip()
    if not text or text == "null":
        return True
    try:
        obj = json.loads(text)
        if not isinstance(obj, dict):
            return False
        mode = str(obj.get("m") or "")
        if mode == "offline":
            return False
        if mode == "ed25519":
            keys = load_embedded_keys()
            pub = str(pubkey_hex or "").strip().lower() or keys["offline_pubkey_hex"]
            tid = keys["tenant_id"] if tenant_id is None else str(tenant_id or "").strip()
            if not pub or not same_device(obj.get("d"), device_id):
                return False
            exp = str(obj.get("exp") or "0").strip()
            sig = str(obj.get("sig") or "").strip()
            if not sig or not is_exp_valid(exp):
                return False
            return verify_ed25519(pub, build_activation_message(device_id, tid, exp), sig)
        return True
    except Exception:
        return False


def derive_bank_key_v4(tenant_id, storage_dir, device_id):
    """在校验桌面端已激活且租户匹配后，派生 32 位 hex QZBK v4 解密密钥。"""
    tid = str(tenant_id or "").strip()
    if not tid:
        return ""
    keys = load_embedded_keys()
    if not keys["tenant_id"] or keys["tenant_id"] != tid:
        return "DENIED" if keys["tenant_id"] else ""
    if not is_desktop_activated(storage_dir, device_id, keys["offline_pubkey_hex"], keys["tenant_id"]):
        return "DENIED"
    ta, tb = keys["tenant_half_a"], keys["tenant_half_b"]
    if not ta or not tb or len(ta) != len(tb):
        return ""
    master = bytes(a ^ b for a, b in zip(ta, tb))
    return hmac.new(master, ("QZBK_V4_KEY|" + tid).encode("utf-8"), hashlib.sha256).digest()[:16].hex()


def get_asset_key_bytes():
    """拼装构建期注入的 www 资产 AES-128 解密密钥。"""
    keys = load_embedded_keys()
    a, b = keys["asset_half_a"], keys["asset_half_b"]
    if not a or not b or len(a) != 16 or len(b) != 16:
        return None
    return bytes(x ^ y for x, y in zip(a, b))


def decrypt_qze1_bytes(raw_bytes, key16):
    """解密 encrypt_www.js 生成的 QZE1 (AES-128-CBC) 或 QZE2 (gzip + AES-128-CBC) 密文。"""
    if not raw_bytes or len(raw_bytes) < 36:
        raise ValueError("不是有效的 QZE1/QZE2 加密资产")
    magic = raw_bytes[:4]
    if magic not in (QZE1_MAGIC, QZE2_MAGIC):
        raise ValueError("不是有效的 QZE1/QZE2 加密资产")
    if len(key16) != 16:
        raise ValueError("AES-128 密钥长度无效")
    iv = raw_bytes[4:20]
    ct = raw_bytes[20:]
    if len(ct) < 16 or (len(ct) % 16) != 0:
        raise ValueError("密文长度无效")

    lib = _load_libcrypto()
    if lib is not None:
        ctx = lib.EVP_CIPHER_CTX_new()
        if not ctx:
            raise RuntimeError("OpenSSL 上下文初始化失败")
        try:
            if lib.EVP_DecryptInit_ex(ctx, lib.EVP_aes_128_cbc(), None, key16, iv) != 1:
                raise ValueError("AES-128-CBC 初始化失败")
            out = ctypes.create_string_buffer(len(ct) + 32)
            out_len1 = ctypes.c_int(0)
            if lib.EVP_DecryptUpdate(ctx, out, ctypes.byref(out_len1), ct, len(ct)) != 1:
                raise ValueError("AES-128-CBC 解密失败")
            out_len2 = ctypes.c_int(0)
            tail_ptr = ctypes.cast(ctypes.addressof(out) + out_len1.value, ctypes.c_char_p)
            if lib.EVP_DecryptFinal_ex(ctx, tail_ptr, ctypes.byref(out_len2)) != 1:
                raise ValueError("AES-128-CBC 校验或填充无效")
            plain = out.raw[: out_len1.value + out_len2.value]
        finally:
            lib.EVP_CIPHER_CTX_free(ctx)
    else:
        from cryptography.hazmat.primitives import padding
        from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
        dec = Cipher(algorithms.AES(key16), modes.CBC(iv)).decryptor()
        padded = dec.update(ct) + dec.finalize()
        unp = padding.PKCS7(128).unpadder()
        plain = unp.update(padded) + unp.finalize()

    if magic == QZE2_MAGIC:
        return gzip.decompress(plain)
    return plain


def guess_mime(rel_path):
    ext = os.path.splitext(str(rel_path or ""))[1].lower()
    return MIME_TYPES.get(ext, "application/octet-stream")


def read_www_asset_bytes(www_dir, builtin_www_dir, rel_path, asset_key=None):
    """读取桌面端 www 静态资源，自动处理受保护内置文件锁定及 QZE1 (.enc) 内存解密。

    返回:
        (bytes_or_none, mime_str)
    """
    rel = str(rel_path or "").replace("\\", "/").lstrip("/")
    if not rel or rel == "/":
        rel = "index.html"
    parts = [p for p in rel.split("/") if p]
    if not parts or any(p in ("..", ".") for p in parts):
        return None, "text/plain; charset=utf-8"

    norm_rel = "/".join(parts)
    is_protected = norm_rel.lower() in PROTECTED_BUILTIN_FILES
    base_dir = builtin_www_dir if is_protected else (www_dir or builtin_www_dir)
    if not base_dir:
        return None, guess_mime(norm_rel)

    abs_root = os.path.abspath(base_dir)
    abs_target = os.path.abspath(os.path.join(abs_root, *parts))
    if abs_target != abs_root and not abs_target.startswith(abs_root + os.sep):
        return None, "text/plain; charset=utf-8"

    key = asset_key if asset_key is not None else get_asset_key_bytes()
    enc_path = abs_target + ".enc"
    is_hot_dir = bool(
        www_dir
        and builtin_www_dir
        and os.path.normcase(os.path.abspath(www_dir)) != os.path.normcase(os.path.abspath(builtin_www_dir))
    )

    # 热更新目录中非受保护文件优先读取解压后的明文，避免拷贝残留的旧 .enc 遮蔽新版本
    if is_hot_dir and not is_protected:
        if os.path.isfile(abs_target):
            with open(abs_target, "rb") as f:
                return f.read(), guess_mime(norm_rel)
        if key and os.path.isfile(enc_path):
            with open(enc_path, "rb") as f:
                raw = f.read()
            return decrypt_qze1_bytes(raw, key), guess_mime(norm_rel)
        return None, guess_mime(norm_rel)

    if key and os.path.isfile(enc_path):
        with open(enc_path, "rb") as f:
            raw = f.read()
        return decrypt_qze1_bytes(raw, key), guess_mime(norm_rel)

    if os.path.isfile(abs_target):
        with open(abs_target, "rb") as f:
            return f.read(), guess_mime(norm_rel)

    return None, guess_mime(norm_rel)
