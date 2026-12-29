// ==========================================================================
// 刷题壳 · 跨端统一密码学与本地存储加密基础模块 (QuizCrypto)
// --------------------------------------------------------------------------
// 职责：
//   1. 纯 JS RFC 8032 Ed25519 非对称签名验证（兼容 file:// WebView，零外部依赖）
//   2. QZ2 离线激活码格式规范解析与报文拼接
//   3. 本地题库 Vault v1 (QZV1 + IV + AES-128-CBC) 加密与解密
// ==========================================================================
(function (root) {
  'use strict';

  // ==================== 基础编码工具 ====================

  /**
   * 将十六进制字符串转为字节数组。
   * @param {string} hex 十六进制字符串
   * @returns {Uint8Array} 字节数组
   */
  function hexToBytes(hex) {
    var clean = String(hex || '').trim().replace(/^0x/i, '');
    if (clean.length % 2 !== 0) throw new Error('无效的十六进制字符串长度');
    var out = new Uint8Array(clean.length / 2);
    for (var i = 0; i < out.length; i++) {
      var v = parseInt(clean.substr(i * 2, 2), 16);
      if (isNaN(v)) throw new Error('无效的十六进制字符');
      out[i] = v;
    }
    return out;
  }

  /**
   * 将字节数组转为小写十六进制字符串。
   * @param {Uint8Array|Array<number>} bytes 字节数组
   * @returns {string} 小写十六进制字符串
   */
  function bytesToHex(bytes) {
    if (!bytes) return '';
    var out = '';
    for (var i = 0; i < bytes.length; i++) {
      out += (bytes[i] & 0xff).toString(16).padStart(2, '0');
    }
    return out;
  }

  /**
   * 将 UTF-8 字符串编码为 Uint8Array。
   * @param {string} str 输入字符串
   * @returns {Uint8Array} UTF-8 字节数组
   */
  function utf8ToBytes(str) {
    var s = String(str == null ? '' : str);
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(s);
    }
    var utf8 = unescape(encodeURIComponent(s));
    var out = new Uint8Array(utf8.length);
    for (var i = 0; i < utf8.length; i++) out[i] = utf8.charCodeAt(i) & 0xff;
    return out;
  }

  /**
   * 将字节数组解码为 UTF-8 字符串。
   * @param {Uint8Array} bytes 字节数组
   * @returns {string} 解码后的字符串
   */
  function bytesToUtf8(bytes) {
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder('utf-8').decode(bytes);
    }
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return decodeURIComponent(escape(bin));
  }

  /**
   * 将字节数组编码为无填充 Base64Url 字符串。
   * @param {Uint8Array} bytes 字节数组
   * @returns {string} Base64Url 字符串
   */
  function base64UrlEncode(bytes) {
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i] & 0xff);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  /**
   * 将 Base64Url（或标准 Base64）字符串解码为 Uint8Array。
   * @param {string} b64u Base64Url 字符串
   * @returns {Uint8Array} 解码后的字节数组
   */
  function base64UrlDecode(b64u) {
    var s = String(b64u || '').trim().replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4 !== 0) s += '=';
    var bin = atob(s);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i) & 0xff;
    return out;
  }

  function constTimeEqualBytes(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    var diff = 0;
    for (var i = 0; i < a.length; i++) diff |= (a[i] ^ b[i]);
    return diff === 0;
  }

  // ==================== 纯 JS SHA-256 与 SHA-512 ====================

  var SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  /**
   * 计算任意字节数组的 SHA-256 摘要。
   * @param {Uint8Array} msgBytes 输入字节数组
   * @returns {Uint8Array} 32 字节摘要
   */
  function sha256Raw(msgBytes) {
    var msg = msgBytes instanceof Uint8Array ? msgBytes : new Uint8Array(msgBytes || 0);
    var bitLen = msg.length * 8;
    var padLen = ((msg.length + 8) >> 6) * 64 + 64;
    var padded = new Uint8Array(padLen);
    padded.set(msg);
    padded[msg.length] = 0x80;
    var dv = new DataView(padded.buffer);
    dv.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
    dv.setUint32(padLen - 4, bitLen >>> 0, false);

    var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var w = new Int32Array(64);
    for (var i = 0; i < padLen; i += 64) {
      for (var t = 0; t < 16; t++) w[t] = dv.getInt32(i + t * 4, false);
      for (t = 16; t < 64; t++) {
        var s0 = ((w[t - 15] >>> 7) | (w[t - 15] << 25)) ^ ((w[t - 15] >>> 18) | (w[t - 15] << 14)) ^ (w[t - 15] >>> 3);
        var s1 = ((w[t - 2] >>> 17) | (w[t - 2] << 15)) ^ ((w[t - 2] >>> 19) | (w[t - 2] << 13)) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (t = 0; t < 64; t++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ (~e & g);
        var temp1 = (hh + S1 + ch + SHA256_K[t] + w[t]) | 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (S0 + maj) | 0;
        hh = g; g = f; f = e; e = (d + temp1) | 0;
        d = c; c = b; b = a; a = (temp1 + temp2) | 0;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
      h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
    }
    var out = new Uint8Array(32);
    var outDv = new DataView(out.buffer);
    for (var j = 0; j < 8; j++) outDv.setUint32(j * 4, h[j] >>> 0, false);
    return out;
  }

  var MASK64 = 0xffffffffffffffffn;
  var SHA512_K = [
    0x428a2f98d728ae22n, 0x7137449123ef65cdn, 0xb5c0fbcfec4d3b2fn, 0xe9b5dba58189dbbcn,
    0x3956c25bf348b538n, 0x59f111f1b605d019n, 0x923f82a4af194f9bn, 0xab1c5ed5da6d8118n,
    0xd807aa98a3030242n, 0x12835b0145706fben, 0x243185be4ee4b28cn, 0x550c7dc3d5ffb4e2n,
    0x72be5d74f27b896fn, 0x80deb1fe3b1696b1n, 0x9bdc06a725c71235n, 0xc19bf174cf692694n,
    0xe49b69c19ef14ad2n, 0xefbe4786384f25e3n, 0x0fc19dc68b8cd5b5n, 0x240ca1cc77ac9c65n,
    0x2de92c6f592b0275n, 0x4a7484aa6ea6e483n, 0x5cb0a9dcbd41fbd4n, 0x76f988da831153b5n,
    0x983e5152ee66dfabn, 0xa831c66d2db43210n, 0xb00327c898fb213fn, 0xbf597fc7beef0ee4n,
    0xc6e00bf33da88fc2n, 0xd5a79147930aa725n, 0x06ca6351e003826fn, 0x142929670a0e6e70n,
    0x27b70a8546d22ffcn, 0x2e1b21385c26c926n, 0x4d2c6dfc5ac42aedn, 0x53380d139d95b3dfn,
    0x650a73548baf63den, 0x766a0abb3c77b2a8n, 0x81c2c92e47edaee6n, 0x92722c851482353bn,
    0xa2bfe8a14cf10364n, 0xa81a664bbc423001n, 0xc24b8b70d0f89791n, 0xc76c51a30654be30n,
    0xd192e819d6ef5218n, 0xd69906245565a910n, 0xf40e35855771202an, 0x106aa07032bbd1b8n,
    0x19a4c116b8d2d0c8n, 0x1e376c085141ab53n, 0x2748774cdf8eeb99n, 0x34b0bcb5e19b48a8n,
    0x391c0cb3c5c95a63n, 0x4ed8aa4ae3418acbn, 0x5b9cca4f7763e373n, 0x682e6ff3d6b2b8a3n,
    0x748f82ee5defb2fcn, 0x78a5636f43172f60n, 0x84c87814a1f0ab72n, 0x8cc702081a6439ecn,
    0x90befffa23631e28n, 0xa4506cebde82bde9n, 0xbef9a3f7b2c67915n, 0xc67178f2e372532bn,
    0xca273eceea26619cn, 0xd186b8c721c0c207n, 0xeada7dd6cde0eb1en, 0xf57d4f7fee6ed178n,
    0x06f067aa72176fban, 0x0a637dc5a2c898a6n, 0x113f9804bef90daen, 0x1b710b35131c471bn,
    0x28db77f523047d84n, 0x32caab7b40c72493n, 0x3c9ebe0a15c9bebcn, 0x431d67c49c100d4cn,
    0x4cc5d4becb3e42b6n, 0x597f299cfc657e2an, 0x5fcb6fab3ad6faecn, 0x6c44198c4a475817n
  ];

  function rotr64(x, n) {
    return ((x >> BigInt(n)) | (x << BigInt(64 - n))) & MASK64;
  }

  /**
   * 计算任意字节数组的 SHA-512 摘要（基于 BigInt，精确 64 位无符号运算）。
   * @param {Uint8Array} msgBytes 输入字节数组
   * @returns {Uint8Array} 64 字节摘要
   */
  function sha512Raw(msgBytes) {
    var msg = msgBytes instanceof Uint8Array ? msgBytes : new Uint8Array(msgBytes || 0);
    var totalBlocks = Math.floor((msg.length + 17 + 127) / 128);
    var padLen = totalBlocks * 128;
    var padded = new Uint8Array(padLen);
    padded.set(msg);
    padded[msg.length] = 0x80;
    var bitLen = BigInt(msg.length) * 8n;
    for (var b = 0; b < 16; b++) {
      padded[padLen - 1 - b] = Number((bitLen >> BigInt(b * 8)) & 0xffn);
    }

    var h = [
      0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
      0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n
    ];
    var w = new Array(80);
    for (var off = 0; off < padLen; off += 128) {
      for (var t = 0; t < 16; t++) {
        var v = 0n;
        var base = off + t * 8;
        for (var k = 0; k < 8; k++) v = (v << 8n) | BigInt(padded[base + k]);
        w[t] = v;
      }
      for (t = 16; t < 80; t++) {
        var w15 = w[t - 15], w2 = w[t - 2];
        var s0 = rotr64(w15, 1) ^ rotr64(w15, 8) ^ (w15 >> 7n);
        var s1 = rotr64(w2, 19) ^ rotr64(w2, 61) ^ (w2 >> 6n);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) & MASK64;
      }
      var a = h[0], b0 = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (t = 0; t < 80; t++) {
        var S1 = rotr64(e, 14) ^ rotr64(e, 18) ^ rotr64(e, 41);
        var ch = (e & f) ^ ((~e & MASK64) & g);
        var temp1 = (hh + S1 + ch + SHA512_K[t] + w[t]) & MASK64;
        var S0 = rotr64(a, 28) ^ rotr64(a, 34) ^ rotr64(a, 39);
        var maj = (a & b0) ^ (a & c) ^ (b0 & c);
        var temp2 = (S0 + maj) & MASK64;
        hh = g; g = f; f = e; e = (d + temp1) & MASK64;
        d = c; c = b0; b0 = a; a = (temp1 + temp2) & MASK64;
      }
      h[0] = (h[0] + a) & MASK64; h[1] = (h[1] + b0) & MASK64;
      h[2] = (h[2] + c) & MASK64; h[3] = (h[3] + d) & MASK64;
      h[4] = (h[4] + e) & MASK64; h[5] = (h[5] + f) & MASK64;
      h[6] = (h[6] + g) & MASK64; h[7] = (h[7] + hh) & MASK64;
    }

    var out = new Uint8Array(64);
    for (var i = 0; i < 8; i++) {
      var word = h[i];
      for (var byteIdx = 7; byteIdx >= 0; byteIdx--) {
        out[i * 8 + byteIdx] = Number(word & 0xffn);
        word >>= 8n;
      }
    }
    return out;
  }

  // ==================== 纯 JS RFC 8032 Ed25519 验签 ====================

  var ED_P = (1n << 255n) - 19n;
  var ED_L = (1n << 252n) + 27742317777372353535851937790883648493n;

  function modP(a) {
    var r = a % ED_P;
    return r >= 0n ? r : r + ED_P;
  }

  function powModP(base, exp) {
    var res = 1n;
    var b = modP(base);
    var e = exp;
    while (e > 0n) {
      if (e & 1n) res = (res * b) % ED_P;
      b = (b * b) % ED_P;
      e >>= 1n;
    }
    return res;
  }

  var ED_D = modP(-121665n * powModP(121666n, ED_P - 2n));
  var ED_D2 = modP(ED_D * 2n);
  var ED_SQRT_M1 = powModP(2n, (ED_P - 1n) / 4n);
  var ED_BY = modP(4n * powModP(5n, ED_P - 2n));
  var ED_BX = (function () {
    var y2 = modP(ED_BY * ED_BY);
    var u = modP(y2 - 1n);
    var v = modP(ED_D * y2 + 1n);
    var x = modP(u * powModP(v, 3n) * powModP(modP(u * powModP(v, 7n)), (ED_P - 5n) / 8n));
    if (modP(v * x * x) !== u) x = modP(x * ED_SQRT_M1);
    if ((x & 1n) === 1n) x = modP(-x);
    return x;
  })();
  var ED_B = [ED_BX, ED_BY, 1n, modP(ED_BX * ED_BY)];
  var ED_ZERO = [0n, 1n, 1n, 0n];

  function bytesToLittleEndianBigInt(bytes) {
    var out = 0n;
    for (var i = bytes.length - 1; i >= 0; i--) {
      out = (out << 8n) | BigInt(bytes[i]);
    }
    return out;
  }

  function pointAdd(P1, P2) {
    var X1 = P1[0], Y1 = P1[1], Z1 = P1[2], T1 = P1[3];
    var X2 = P2[0], Y2 = P2[1], Z2 = P2[2], T2 = P2[3];
    var A = modP((Y1 - X1) * (Y2 - X2));
    var B = modP((Y1 + X1) * (Y2 + X2));
    var C = modP(T1 * ED_D2 * T2);
    var D = modP(Z1 * 2n * Z2);
    var E = modP(B - A);
    var F = modP(D - C);
    var G = modP(D + C);
    var H = modP(B + A);
    return [modP(E * F), modP(G * H), modP(F * G), modP(E * H)];
  }

  function pointDouble(P1) {
    var X1 = P1[0], Y1 = P1[1], Z1 = P1[2];
    var A = modP(X1 * X1);
    var B = modP(Y1 * Y1);
    var C = modP(2n * Z1 * Z1);
    var H = modP(A + B);
    var xPlusY = modP(X1 + Y1);
    var E = modP(H - modP(xPlusY * xPlusY));
    var G = modP(A - B);
    var F = modP(C + G);
    return [modP(E * F), modP(G * H), modP(F * G), modP(E * H)];
  }

  function pointMul(P1, scalar) {
    var Q = ED_ZERO;
    var N = P1;
    var k = scalar;
    while (k > 0n) {
      if (k & 1n) Q = pointAdd(Q, N);
      N = pointDouble(N);
      k >>= 1n;
    }
    return Q;
  }

  function decodePoint(bytes32) {
    if (!bytes32 || bytes32.length !== 32) return null;
    var copy = new Uint8Array(bytes32);
    var sign = (copy[31] >> 7) & 1;
    copy[31] &= 0x7f;
    var y = bytesToLittleEndianBigInt(copy);
    if (y >= ED_P) return null;
    var y2 = modP(y * y);
    var u = modP(y2 - 1n);
    var v = modP(ED_D * y2 + 1n);
    var v3 = modP(v * v * v);
    var v7 = modP(v3 * v3 * v);
    var x = modP(u * v3 * powModP(modP(u * v7), (ED_P - 5n) / 8n));
    var vx2 = modP(v * x * x);
    if (vx2 !== u) {
      if (vx2 === modP(-u)) {
        x = modP(x * ED_SQRT_M1);
      } else {
        return null;
      }
    }
    if (x === 0n && sign === 1) return null;
    if (Number(x & 1n) !== sign) x = modP(-x);
    return [x, y, 1n, modP(x * y)];
  }

  function pointsEqual(P1, P2) {
    var x1z2 = modP(P1[0] * P2[2]);
    var x2z1 = modP(P2[0] * P1[2]);
    var y1z2 = modP(P1[1] * P2[2]);
    var y2z1 = modP(P2[1] * P1[2]);
    return x1z2 === x2z1 && y1z2 === y2z1;
  }

  /**
   * 按 RFC 8032 验证 Ed25519 签名（共轭因子 8 防小组子点攻击）。
   * @param {Uint8Array} publicKey32 32 字节原始公钥
   * @param {Uint8Array} messageBytes 原始消息字节
   * @param {Uint8Array} signature64 64 字节签名
   * @returns {boolean} 验签是否通过
   */
  function verifyEd25519(publicKey32, messageBytes, signature64) {
    try {
      if (!(publicKey32 instanceof Uint8Array)) publicKey32 = new Uint8Array(publicKey32 || 0);
      if (!(messageBytes instanceof Uint8Array)) messageBytes = new Uint8Array(messageBytes || 0);
      if (!(signature64 instanceof Uint8Array)) signature64 = new Uint8Array(signature64 || 0);
      if (publicKey32.length !== 32 || signature64.length !== 64) return false;

      var A = decodePoint(publicKey32);
      if (!A) return false;

      var rBytes = signature64.subarray(0, 32);
      var sBytes = signature64.subarray(32, 64);
      var R = decodePoint(rBytes);
      if (!R) return false;

      var S = bytesToLittleEndianBigInt(sBytes);
      if (S >= ED_L) return false;

      var hInput = new Uint8Array(64 + messageBytes.length);
      hInput.set(rBytes, 0);
      hInput.set(publicKey32, 32);
      hInput.set(messageBytes, 64);
      var hDigest = sha512Raw(hInput);
      var k = bytesToLittleEndianBigInt(hDigest) % ED_L;

      // 校验 [8][S]B == [8]R + [8][k]A
      var lhs = pointMul(ED_B, (8n * S) % ED_L);
      var rhs = pointAdd(pointMul(R, 8n), pointMul(A, (8n * k) % ED_L));
      return pointsEqual(lhs, rhs);
    } catch (_) {
      return false;
    }
  }

  /**
   * 使用十六进制公钥与 UTF-8 字符串消息验证 Ed25519 签名。
   * @param {string} pubKeyHex 64 位十六进制 Ed25519 公钥
   * @param {string|Uint8Array} message 消息文本或字节
   * @param {string|Uint8Array} sigInput 128 位十六进制、Base64Url 或 64 字节数组签名
   * @returns {boolean} 验签是否通过
   */
  function verifyEd25519Hex(pubKeyHex, message, sigInput) {
    try {
      var cleanPub = String(pubKeyHex || '').trim();
      if (!/^[0-9a-fA-F]{64}$/.test(cleanPub)) return false;
      var pubBytes = hexToBytes(cleanPub);
      var msgBytes = message instanceof Uint8Array ? message : utf8ToBytes(String(message || ''));
      var sigBytes;
      if (sigInput instanceof Uint8Array) {
        sigBytes = sigInput;
      } else {
        var s = String(sigInput || '').trim();
        if (/^[0-9a-fA-F]{128}$/.test(s)) sigBytes = hexToBytes(s);
        else sigBytes = base64UrlDecode(s);
      }
      return verifyEd25519(pubBytes, msgBytes, sigBytes);
    } catch (_) {
      return false;
    }
  }

  // ==================== QZ2 离线激活码解析与规范报文 ====================

  /**
   * 从用户粘贴的整段文本中提取并规范化 QZ2 Ed25519 离线激活码。
   * 格式：QZ2-<86位Base64Url> 或 QZ2-YYYYMMDD-<86位Base64Url>
   * @param {string} rawText 用户输入（支持含微信文案的多行文本）
   * @returns {{version:number, exp:string, sigB64Url:string, normalizedCode:string}|null}
   */
  function parseEd25519ActivationInput(rawText) {
    var raw = String(rawText || '').trim();
    if (!raw) return null;
    var m = raw.match(/QZ2-(?:(\d{8})-)?([A-Za-z0-9_-]{86})(?![A-Za-z0-9_-])/);
    if (!m) return null;
    var exp = m[1] || '0';
    var sigB64Url = m[2];
    try {
      var sigBytes = base64UrlDecode(sigB64Url);
      if (sigBytes.length !== 64) return null;
    } catch (_) {
      return null;
    }
    return {
      version: 2,
      exp: exp,
      sigB64Url: sigB64Url,
      normalizedCode: exp !== '0' ? ('QZ2-' + exp + '-' + sigB64Url) : ('QZ2-' + sigB64Url)
    };
  }

  /**
   * 构造跨四端逐字节一致的激活码签名明文。
   * @param {string} deviceCode 设备展示短码（大写字母数字）
   * @param {string} [tenantId] 租户标识
   * @param {string} [expStr] 到期日期 YYYYMMDD 或 '0'
   * @returns {string} 签名原文
   */
  function buildActivationMessage(deviceCode, tenantId, expStr) {
    var dev = String(deviceCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    var tid = String(tenantId || '').trim();
    var exp = String(expStr || '0').trim() || '0';
    return 'QZACT2|' + dev + '|' + tid + '|' + exp;
  }

  /**
   * 获取当前本地日期 YYYYMMDD 字符串（用于有效期检查）。
   * @returns {string} 8 位日期字符串
   */
  function todayYyyymmdd() {
    var d = new Date();
    var y = d.getFullYear();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return String(y) + m + day;
  }

  /**
   * 检查 QZ2 激活码有效期是否仍有效。
   * @param {string} expStr '0' 或 'YYYYMMDD'
   * @returns {boolean} 是否未过期
   */
  function isActivationExpValid(expStr) {
    var exp = String(expStr || '0').trim();
    if (!exp || exp === '0') return true;
    if (!/^\d{8}$/.test(exp)) return false;
    return todayYyyymmdd() <= exp;
  }

  // ==================== 纯 JS AES-128-CBC (Vault v1 本地加密存储) ====================

  var SBOX = new Uint8Array([
    0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
    0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
    0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
    0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
    0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
    0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
    0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
    0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
    0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
    0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
    0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
    0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
    0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
    0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
    0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
    0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16
  ]);
  var INV_SBOX = new Uint8Array(256);
  for (var si = 0; si < 256; si++) INV_SBOX[SBOX[si]] = si;

  function xtime(x) {
    return ((x << 1) ^ ((x & 0x80) ? 0x1b : 0)) & 0xff;
  }

  function gmul(a, b) {
    var p = 0;
    for (var i = 0; i < 8; i++) {
      if (b & 1) p ^= a;
      a = xtime(a);
      b >>= 1;
    }
    return p;
  }

  var XTIME_TAB = new Uint8Array(256);
  var MUL_0E = new Uint8Array(256);
  var MUL_0B = new Uint8Array(256);
  var MUL_0D = new Uint8Array(256);
  var MUL_09 = new Uint8Array(256);
  for (var gi = 0; gi < 256; gi++) {
    XTIME_TAB[gi] = xtime(gi);
    MUL_0E[gi] = gmul(gi, 0x0e);
    MUL_0B[gi] = gmul(gi, 0x0b);
    MUL_0D[gi] = gmul(gi, 0x0d);
    MUL_09[gi] = gmul(gi, 0x09);
  }

  function bytesToBase64(bytes) {
    var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
    var CHUNK = 0x4000;
    var parts = [];
    for (var i = 0; i < u8.length; i += CHUNK) {
      var sub = u8.subarray(i, Math.min(i + CHUNK, u8.length));
      var bin = '';
      for (var j = 0; j < sub.length; j++) bin += String.fromCharCode(sub[j]);
      parts.push(bin);
    }
    return btoa(parts.join(''));
  }

  function base64ToBytes(b64) {
    var bin = atob(String(b64 || ''));
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  var _vaultPendingSeq = 0;
  function getVaultCryptoPendingMap() {
    var host = typeof window !== 'undefined' ? window : globalThis;
    if (!host.__vaultCryptoPending) host.__vaultCryptoPending = new Map();
    if (!host.__onVaultCryptoDone) {
      host.__onVaultCryptoDone = function (reqId, ok, payload) {
        var map = host.__vaultCryptoPending;
        var entry = map && map.get(String(reqId));
        if (!entry) return;
        map.delete(String(reqId));
        clearTimeout(entry.timer);
        if (ok) {
          entry.resolve(String(payload || ''));
        } else {
          var msg = String(payload || 'native_vault_crypto_error');
          var err = new Error(msg);
          if (msg === 'BAD_PADDING') err.code = 'VAULT_BAD_PADDING';
          entry.reject(err);
        }
      };
    }
    return host.__vaultCryptoPending;
  }

  /**
   * 调用 Android 原生后台线程执行 AES-128-CBC 硬件加速加解密。
   * 返回 Uint8Array；若平台不支持或线程池拒绝则返回 null 以便回退纯 JS。
   */
  async function runNativeVaultAesCbc(mode, inputBytes, key16, iv16) {
    var bridge = (typeof window !== 'undefined' && window.__SecurityEngine) ? window.__SecurityEngine : null;
    if (!bridge || typeof bridge.vaultAesCbcAsync !== 'function') return null;
    var map = getVaultCryptoPendingMap();
    var reqId = 'vc_' + (++_vaultPendingSeq) + '_' + Date.now();
    var dataB64 = bytesToBase64(inputBytes);
    var keyHex = bytesToHex(key16);
    var ivHex = bytesToHex(iv16);
    return await new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        if (!map.has(reqId)) return;
        map.delete(reqId);
        reject(new Error('native_vault_crypto_timeout'));
      }, 30000);
      map.set(reqId, {
        resolve: function (outB64) {
          try {
            resolve(base64ToBytes(outB64));
          } catch (e) {
            reject(e);
          }
        },
        reject: reject,
        timer: timer
      });
      var accepted = false;
      try {
        accepted = Boolean(bridge.vaultAesCbcAsync(reqId, mode, dataB64, keyHex, ivHex));
      } catch (e) {
        accepted = false;
      }
      if (!accepted) {
        clearTimeout(timer);
        map.delete(reqId);
        resolve(null);
      }
    });
  }

  function aesKeyExpansion(keyBytes) {
    var w = new Uint32Array(44);
    for (var i = 0; i < 4; i++) {
      w[i] = ((keyBytes[4 * i] << 24) | (keyBytes[4 * i + 1] << 16) | (keyBytes[4 * i + 2] << 8) | keyBytes[4 * i + 3]) >>> 0;
    }
    var rcon = [0x01000000, 0x02000000, 0x04000000, 0x08000000, 0x10000000, 0x20000000, 0x40000000, 0x80000000, 0x1b000000, 0x36000000];
    for (i = 4; i < 44; i++) {
      var temp = w[i - 1];
      if (i % 4 === 0) {
        temp = ((temp << 8) | (temp >>> 24)) >>> 0;
        temp = ((SBOX[(temp >>> 24) & 0xff] << 24) | (SBOX[(temp >>> 16) & 0xff] << 16) | (SBOX[(temp >>> 8) & 0xff] << 8) | SBOX[temp & 0xff]) >>> 0;
        temp = (temp ^ rcon[(i / 4) - 1]) >>> 0;
      }
      w[i] = (w[i - 4] ^ temp) >>> 0;
    }
    return w;
  }

  function aesEncryptBlockInPlace(s, w) {
    var i, r;
    for (i = 0; i < 4; i++) {
      var rk0 = w[i];
      s[4 * i] ^= (rk0 >>> 24) & 0xff; s[4 * i + 1] ^= (rk0 >>> 16) & 0xff;
      s[4 * i + 2] ^= (rk0 >>> 8) & 0xff; s[4 * i + 3] ^= rk0 & 0xff;
    }
    for (r = 1; r <= 10; r++) {
      for (i = 0; i < 16; i++) s[i] = SBOX[s[i]];
      var t1 = s[1]; s[1] = s[5]; s[5] = s[9]; s[9] = s[13]; s[13] = t1;
      var t2 = s[2]; s[2] = s[10]; s[10] = t2;
      var t6 = s[6]; s[6] = s[14]; s[14] = t6;
      var t3 = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t3;
      if (r < 10) {
        for (i = 0; i < 4; i++) {
          var o = 4 * i;
          var a0 = s[o], a1 = s[o + 1], a2 = s[o + 2], a3 = s[o + 3];
          var x = a0 ^ a1 ^ a2 ^ a3;
          s[o] ^= x ^ XTIME_TAB[a0 ^ a1];
          s[o + 1] ^= x ^ XTIME_TAB[a1 ^ a2];
          s[o + 2] ^= x ^ XTIME_TAB[a2 ^ a3];
          s[o + 3] ^= x ^ XTIME_TAB[a3 ^ a0];
        }
      }
      for (i = 0; i < 4; i++) {
        var rkr = w[4 * r + i];
        s[4 * i] ^= (rkr >>> 24) & 0xff; s[4 * i + 1] ^= (rkr >>> 16) & 0xff;
        s[4 * i + 2] ^= (rkr >>> 8) & 0xff; s[4 * i + 3] ^= rkr & 0xff;
      }
    }
  }

  function aesDecryptBlockInPlace(s, w) {
    var i, r;
    for (i = 0; i < 4; i++) {
      var rk10 = w[40 + i];
      s[4 * i] ^= (rk10 >>> 24) & 0xff; s[4 * i + 1] ^= (rk10 >>> 16) & 0xff;
      s[4 * i + 2] ^= (rk10 >>> 8) & 0xff; s[4 * i + 3] ^= rk10 & 0xff;
    }
    for (r = 9; r >= 0; r--) {
      var t1 = s[13]; s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t1;
      var t2 = s[2]; s[2] = s[10]; s[10] = t2;
      var t6 = s[6]; s[6] = s[14]; s[14] = t6;
      var t3 = s[3]; s[3] = s[7]; s[7] = s[11]; s[11] = s[15]; s[15] = t3;
      for (i = 0; i < 16; i++) s[i] = INV_SBOX[s[i]];
      for (i = 0; i < 4; i++) {
        var rkr = w[4 * r + i];
        s[4 * i] ^= (rkr >>> 24) & 0xff; s[4 * i + 1] ^= (rkr >>> 16) & 0xff;
        s[4 * i + 2] ^= (rkr >>> 8) & 0xff; s[4 * i + 3] ^= rkr & 0xff;
      }
      if (r > 0) {
        for (i = 0; i < 4; i++) {
          var o = 4 * i;
          var a0 = s[o], a1 = s[o + 1], a2 = s[o + 2], a3 = s[o + 3];
          s[o] = MUL_0E[a0] ^ MUL_0B[a1] ^ MUL_0D[a2] ^ MUL_09[a3];
          s[o + 1] = MUL_09[a0] ^ MUL_0E[a1] ^ MUL_0B[a2] ^ MUL_0D[a3];
          s[o + 2] = MUL_0D[a0] ^ MUL_09[a1] ^ MUL_0E[a2] ^ MUL_0B[a3];
          s[o + 3] = MUL_0B[a0] ^ MUL_0D[a1] ^ MUL_09[a2] ^ MUL_0E[a3];
        }
      }
    }
  }

  function randomBytes(n) {
    var out = new Uint8Array(n);
    try {
      if (typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function') {
        crypto.getRandomValues(out);
        return out;
      }
    } catch (_) {}
    for (var i = 0; i < n; i++) out[i] = Math.floor(Math.random() * 256) & 0xff;
    return out;
  }

  var VAULT_JS_CHUNK_BLOCKS = 2048; // 每 32KB 让出一次事件循环，杜绝冻结 UI

  async function aes128CbcEncrypt(plainBytes, key16, iv16) {
    if (typeof crypto !== 'undefined' && crypto && crypto.subtle && typeof crypto.subtle.importKey === 'function') {
      try {
        var ck = await crypto.subtle.importKey('raw', key16, { name: 'AES-CBC' }, false, ['encrypt']);
        var buf = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: iv16 }, ck, plainBytes);
        return new Uint8Array(buf);
      } catch (_) {}
    }
    try {
      var nativeEnc = await runNativeVaultAesCbc('encrypt', plainBytes, key16, iv16);
      if (nativeEnc) return nativeEnc;
    } catch (_) {}
    var pad = 16 - (plainBytes.length % 16);
    var padded = new Uint8Array(plainBytes.length + pad);
    padded.set(plainBytes);
    padded.fill(pad, plainBytes.length);
    var w = aesKeyExpansion(key16);
    var out = new Uint8Array(padded.length);
    var blk = new Uint8Array(16);
    var prev = new Uint8Array(iv16);
    var blocks = 0;
    for (var off = 0; off < padded.length; off += 16) {
      for (var j = 0; j < 16; j++) blk[j] = padded[off + j] ^ prev[j];
      aesEncryptBlockInPlace(blk, w);
      out.set(blk, off);
      prev = out.subarray(off, off + 16);
      blocks++;
      if (blocks % VAULT_JS_CHUNK_BLOCKS === 0) {
        await new Promise(function (r) { setTimeout(r, 0); });
      }
    }
    return out;
  }

  async function aes128CbcDecrypt(cipherBytes, key16, iv16) {
    if (!cipherBytes || cipherBytes.length === 0 || cipherBytes.length % 16 !== 0) {
      throw new Error('AES 密文对齐异常');
    }
    if (typeof crypto !== 'undefined' && crypto && crypto.subtle && typeof crypto.subtle.importKey === 'function') {
      try {
        var ck = await crypto.subtle.importKey('raw', key16, { name: 'AES-CBC' }, false, ['decrypt']);
        var buf = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: iv16 }, ck, cipherBytes);
        return new Uint8Array(buf);
      } catch (e) {
        if (e && e.name === 'OperationError') {
          throw new Error('本地题库解密校验失败（设备密钥不匹配或数据损坏）');
        }
      }
    }
    try {
      var nativeDec = await runNativeVaultAesCbc('decrypt', cipherBytes, key16, iv16);
      if (nativeDec) return nativeDec;
    } catch (e) {
      if (e && e.code === 'VAULT_BAD_PADDING') {
        throw new Error('本地题库解密校验失败（设备密钥不匹配或数据损坏）');
      }
    }
    var w = aesKeyExpansion(key16);
    var out = new Uint8Array(cipherBytes.length);
    var blk = new Uint8Array(16);
    var prev = iv16;
    var blocks = 0;
    for (var off = 0; off < cipherBytes.length; off += 16) {
      for (var c = 0; c < 16; c++) blk[c] = cipherBytes[off + c];
      aesDecryptBlockInPlace(blk, w);
      for (var j = 0; j < 16; j++) out[off + j] = blk[j] ^ prev[j];
      prev = cipherBytes.subarray(off, off + 16);
      blocks++;
      if (blocks % VAULT_JS_CHUNK_BLOCKS === 0) {
        await new Promise(function (r) { setTimeout(r, 0); });
      }
    }
    var pad = out[out.length - 1];
    if (pad < 1 || pad > 16 || pad > out.length) {
      throw new Error('本地题库解密填充校验失败');
    }
    for (var pi = 1; pi <= pad; pi++) {
      if (out[out.length - pi] !== pad) throw new Error('本地题库解密填充异常');
    }
    return out.subarray(0, out.length - pad);
  }

  // ==================== Vault v1 本地题库加密封装 ====================

  var VAULT_MAGIC = [0x51, 0x5a, 0x56, 0x31]; // "QZV1"

  /**
   * 基于设备 ID 派生 16 字节本地 AES-128 Vault 密钥。
   * @param {string} deviceId 设备标识
   * @returns {Uint8Array} 16 字节密钥
   */
  function deriveLocalVaultKey(deviceId) {
    var norm = String(deviceId || 'LOCAL_FALLBACK').replace(/^(AND:|DEV:)/i, '').toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!norm) norm = 'LOCAL_FALLBACK';
    var digest = sha256Raw(utf8ToBytes('QZ_VAULT_V1|' + norm + '|quizshell_local_2026'));
    return digest.subarray(0, 16);
  }

  /**
   * 判断字节流是否为 QZV1 加密题库容器。
   * @param {Uint8Array|ArrayBuffer} bytes 输入数据
   * @returns {boolean} 是否为 QZV1 格式
   */
  function isVaultPayload(bytes) {
    if (!bytes) return false;
    var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (u8.length < 24) return false;
    return u8[0] === VAULT_MAGIC[0] && u8[1] === VAULT_MAGIC[1] && u8[2] === VAULT_MAGIC[2] && u8[3] === VAULT_MAGIC[3];
  }

  /**
   * 将题库 JSON 对象序列化并加密为 QZV1 二进制载荷（绑定当前设备）。
   * @param {Object} obj 题库对象
   * @param {string} deviceId 设备标识
   * @returns {Promise<Uint8Array>} QZV1 密文容器
   */
  async function encryptVaultJson(obj, deviceId) {
    var key16 = deriveLocalVaultKey(deviceId);
    var iv16 = randomBytes(16);
    var plain = utf8ToBytes(JSON.stringify(obj));
    var ct = await aes128CbcEncrypt(plain, key16, iv16);
    var out = new Uint8Array(20 + ct.length);
    out[0] = VAULT_MAGIC[0]; out[1] = VAULT_MAGIC[1]; out[2] = VAULT_MAGIC[2]; out[3] = VAULT_MAGIC[3];
    out.set(iv16, 4);
    out.set(ct, 20);
    return out;
  }

  /**
   * 将 QZV1 二进制载荷解密并反序列化为题库 JSON 对象。
   * @param {Uint8Array|ArrayBuffer} payload QZV1 密文容器
   * @param {string} deviceId 设备标识
   * @returns {Promise<Object>} 还原后的题库对象
   */
  async function decryptVaultJson(payload, deviceId) {
    var u8 = payload instanceof Uint8Array ? payload : new Uint8Array(payload || 0);
    if (!isVaultPayload(u8)) throw new Error('无效的 QZV1 本地题库容器');
    var key16 = deriveLocalVaultKey(deviceId);
    var iv16 = u8.subarray(4, 20);
    var ct = u8.subarray(20);
    var plain = await aes128CbcDecrypt(ct, key16, iv16);
    return JSON.parse(bytesToUtf8(plain));
  }

  var api = {
    hexToBytes: hexToBytes,
    bytesToHex: bytesToHex,
    utf8ToBytes: utf8ToBytes,
    bytesToUtf8: bytesToUtf8,
    base64UrlEncode: base64UrlEncode,
    base64UrlDecode: base64UrlDecode,
    constTimeEqualBytes: constTimeEqualBytes,
    sha256Raw: sha256Raw,
    sha512Raw: sha512Raw,
    verifyEd25519: verifyEd25519,
    verifyEd25519Hex: verifyEd25519Hex,
    parseEd25519ActivationInput: parseEd25519ActivationInput,
    buildActivationMessage: buildActivationMessage,
    isActivationExpValid: isActivationExpValid,
    deriveLocalVaultKey: deriveLocalVaultKey,
    isVaultPayload: isVaultPayload,
    encryptVaultJson: encryptVaultJson,
    decryptVaultJson: decryptVaultJson
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.QuizCrypto = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
