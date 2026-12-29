// [分片→shell_importer.js] Web Worker 大包解析管线（自包含源码，VMP 混淆免疫）｜只改分片；改完 npm run build:parts
  // ================= Web Worker 大包解析管线（自包含源码，VMP 混淆免疫） =================
  // 注意：不可用 fn.toString()，否则 tools/vmp_shield.js 控制流平坦化与 RC4 字符串混淆会注入外层闭包变量引用导致 Worker 内 ReferenceError
  const IMPORT_WORKER_LINES = [
    '"use strict";',
    'var BANK_MAGIC = [0x51, 0x5A, 0x42, 0x4B];',
    'var CURRENT_BANK_VERSION = 4;',
    'var BANK_KEY_V2 = [0x73,0x77,0x21,0x62,0x61,0x6e,0x6b,0x5f,0x76,0x32,0x5f,0x71,0x75,0x69,0x7a,0x73,0x68,0x65,0x6c,0x6c,0x5f,0x32,0x30,0x32,0x36,0x5f,0x73,0x65,0x63,0x75,0x72,0x65];',
    'var BANK_KEY_V3 = [0x51,0x7a,0x62,0x6b,0x5f,0x73,0x65,0x63,0x75,0x72,0x65,0x5f,0x32,0x30,0x32,0x36];',
    'var IMAGE_EXT_MIME = { png:"image/png", jpg:"image/jpeg", jpeg:"image/jpeg", gif:"image/gif", webp:"image/webp", bmp:"image/bmp", svg:"image/svg+xml" };',
    'function makeMulTable(b) {',
    '  var t = new Uint8Array(256);',
    '  for (var a = 0; a < 256; a++) {',
    '    var p = 0, aa = a, bb = b;',
    '    for (var c = 0; c < 8; c++) {',
    '      if (bb & 1) p ^= aa;',
    '      var hi = aa & 0x80;',
    '      aa = (aa << 1) & 0xFF;',
    '      if (hi) aa ^= 0x1B;',
    '      bb >>= 1;',
    '    }',
    '    t[a] = p;',
    '  }',
    '  return t;',
    '}',
    'var m0e = makeMulTable(0x0e), m0b = makeMulTable(0x0b), m0d = makeMulTable(0x0d), m09 = makeMulTable(0x09);',
    'var Sbox = new Uint8Array([0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16]);',
    'var InvSbox = new Uint8Array(256);',
    'for (var _si = 0; _si < 256; _si++) InvSbox[Sbox[_si]] = _si;',
    'var CRC_TABLE = new Uint32Array(256);',
    'for (var _ci = 0; _ci < 256; _ci++) { var _c = _ci; for (var _ck = 0; _ck < 8; _ck++) _c = (_c & 1) ? (0xEDB88320 ^ (_c >>> 1)) : (_c >>> 1); CRC_TABLE[_ci] = _c >>> 0; }',
    'function crc32(u8) {',
    '  var crc = 0xFFFFFFFF;',
    '  for (var i = 0; i < u8.length; i++) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ u8[i]) & 0xFF];',
    '  return (crc ^ 0xFFFFFFFF) >>> 0;',
    '}',
    'function isQzbk(bytes) {',
    '  return !!(bytes && bytes.length >= 8 && bytes[0] === BANK_MAGIC[0] && bytes[1] === BANK_MAGIC[1] && bytes[2] === BANK_MAGIC[2] && bytes[3] === BANK_MAGIC[3]);',
    '}',
    'async function aes128CbcDecrypt(ciphertext, keyBytes, ivBytes, report) {',
    '  var sub = (typeof crypto !== "undefined" && crypto && crypto.subtle) ? crypto.subtle : null;',
    '  if (sub && typeof sub.importKey === "function" && typeof sub.decrypt === "function") {',
    '    try {',
    '      var key = await sub.importKey("raw", new Uint8Array(keyBytes), { name: "AES-CBC" }, false, ["decrypt"]);',
    '      var decBuf = await sub.decrypt({ name: "AES-CBC", iv: new Uint8Array(ivBytes) }, key, ciphertext);',
    '      return new Uint8Array(decBuf);',
    '    } catch (e) { if (e && e.name === "OperationError") throw makeFatal("AES 解密校验失败：密钥不匹配或题库文件已损坏"); }',
    '  }',
    '  var w = new Uint32Array(44);',
    '  for (var i = 0; i < 4; i++) w[i] = (keyBytes[4*i] << 24) | (keyBytes[4*i+1] << 16) | (keyBytes[4*i+2] << 8) | keyBytes[4*i+3];',
    '  var Rcon = [0x01000000,0x02000000,0x04000000,0x08000000,0x10000000,0x20000000,0x40000000,0x80000000,0x1b000000,0x36000000];',
    '  for (var r = 4; r < 44; r++) {',
    '    var temp = w[r - 1];',
    '    if (r % 4 === 0) {',
    '      temp = ((temp << 8) | (temp >>> 24)) >>> 0;',
    '      temp = (Sbox[(temp >>> 24) & 0xFF] << 24) | (Sbox[(temp >>> 16) & 0xFF] << 16) | (Sbox[(temp >>> 8) & 0xFF] << 8) | Sbox[temp & 0xFF];',
    '      temp ^= Rcon[(r / 4) - 1];',
    '    }',
    '    w[r] = (w[r - 4] ^ temp) >>> 0;',
    '  }',
    '  function invCipherFast(s) {',
    '    for (var c = 0; c < 4; c++) { var k = w[40 + c]; s[c*4] ^= (k>>>24)&0xFF; s[c*4+1] ^= (k>>>16)&0xFF; s[c*4+2] ^= (k>>>8)&0xFF; s[c*4+3] ^= k&0xFF; }',
    '    for (var round = 9; round >= 1; round--) {',
    '      var t1 = s[13], t2 = s[10], t3 = s[7];',
    '      s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t1;',
    '      s[10] = s[2]; s[2] = t2;',
    '      var t6 = s[14]; s[14] = s[6]; s[6] = t6;',
    '      s[7] = s[11]; s[11] = s[15]; s[15] = s[3]; s[3] = t3;',
    '      for (var ii = 0; ii < 16; ii++) s[ii] = InvSbox[s[ii]];',
    '      for (var c2 = 0; c2 < 4; c2++) { var k2 = w[round*4 + c2]; s[c2*4] ^= (k2>>>24)&0xFF; s[c2*4+1] ^= (k2>>>16)&0xFF; s[c2*4+2] ^= (k2>>>8)&0xFF; s[c2*4+3] ^= k2&0xFF; }',
    '      for (var c3 = 0; c3 < 4; c3++) { var i0=c3*4, i1=i0+1, i2=i0+2, i3=i0+3; var s0=s[i0], s1=s[i1], s2=s[i2], s3=s[i3]; s[i0]=m0e[s0]^m0b[s1]^m0d[s2]^m09[s3]; s[i1]=m09[s0]^m0e[s1]^m0b[s2]^m0d[s3]; s[i2]=m0d[s0]^m09[s1]^m0e[s2]^m0b[s3]; s[i3]=m0b[s0]^m0d[s1]^m09[s2]^m0e[s3]; }',
    '    }',
    '    var f1=s[13], f2=s[10], f3=s[7]; s[13]=s[9]; s[9]=s[5]; s[5]=s[1]; s[1]=f1; s[10]=s[2]; s[2]=f2; var f6=s[14]; s[14]=s[6]; s[6]=f6; s[7]=s[11]; s[11]=s[15]; s[15]=s[3]; s[3]=f3;',
    '    for (var ij = 0; ij < 16; ij++) s[ij] = InvSbox[s[ij]];',
    '    for (var c4 = 0; c4 < 4; c4++) { var k4 = w[c4]; s[c4*4] ^= (k4>>>24)&0xFF; s[c4*4+1] ^= (k4>>>16)&0xFF; s[c4*4+2] ^= (k4>>>8)&0xFF; s[c4*4+3] ^= k4&0xFF; }',
    '  }',
    '  var plaintext = new Uint8Array(ciphertext.length);',
    '  var prev0=ivBytes[0],prev1=ivBytes[1],prev2=ivBytes[2],prev3=ivBytes[3],prev4=ivBytes[4],prev5=ivBytes[5],prev6=ivBytes[6],prev7=ivBytes[7],prev8=ivBytes[8],prev9=ivBytes[9],prev10=ivBytes[10],prev11=ivBytes[11],prev12=ivBytes[12],prev13=ivBytes[13],prev14=ivBytes[14],prev15=ivBytes[15];',
    '  var block = new Uint8Array(16), totalBlocks = Math.max(1, ciphertext.length / 16), blockCount = 0;',
    '  for (var offset = 0; offset < ciphertext.length; offset += 16) {',
    '    for (var bi = 0; bi < 16; bi++) block[bi] = ciphertext[offset + bi];',
    '    invCipherFast(block);',
    '    plaintext[offset]=block[0]^prev0; plaintext[offset+1]=block[1]^prev1; plaintext[offset+2]=block[2]^prev2; plaintext[offset+3]=block[3]^prev3;',
    '    plaintext[offset+4]=block[4]^prev4; plaintext[offset+5]=block[5]^prev5; plaintext[offset+6]=block[6]^prev6; plaintext[offset+7]=block[7]^prev7;',
    '    plaintext[offset+8]=block[8]^prev8; plaintext[offset+9]=block[9]^prev9; plaintext[offset+10]=block[10]^prev10; plaintext[offset+11]=block[11]^prev11;',
    '    plaintext[offset+12]=block[12]^prev12; plaintext[offset+13]=block[13]^prev13; plaintext[offset+14]=block[14]^prev14; plaintext[offset+15]=block[15]^prev15;',
    '    prev0=ciphertext[offset]; prev1=ciphertext[offset+1]; prev2=ciphertext[offset+2]; prev3=ciphertext[offset+3];',
    '    prev4=ciphertext[offset+4]; prev5=ciphertext[offset+5]; prev6=ciphertext[offset+6]; prev7=ciphertext[offset+7];',
    '    prev8=ciphertext[offset+8]; prev9=ciphertext[offset+9]; prev10=ciphertext[offset+10]; prev11=ciphertext[offset+11];',
    '    prev12=ciphertext[offset+12]; prev13=ciphertext[offset+13]; prev14=ciphertext[offset+14]; prev15=ciphertext[offset+15];',
    '    blockCount++;',
    '    if (blockCount % 16384 === 0 && report) {',
    '      var pct = Math.min(50, Math.round(blockCount / totalBlocks * 50));',
    '      report(pct, "正在后台解密题库 (" + Math.round(blockCount / totalBlocks * 100) + "%)…", false);',
    '    }',
    '  }',
    '  if (!plaintext.length) throw makeFatal("AES 解密失败：密文为空");',
    '  var pad = plaintext[plaintext.length - 1];',
    '  if (pad < 1 || pad > 16 || pad > plaintext.length) throw makeFatal("AES 解密校验失败（密钥不匹配或文件损坏）");',
    '  for (var pi = 1; pi <= pad; pi++) { if (plaintext[plaintext.length - pi] !== pad) throw makeFatal("AES 解密校验失败（PKCS7 填充异常）"); }',
    '  return plaintext.subarray(0, plaintext.length - pad);',
    '}',
    'function makeFatal(msg) { var e = new Error(msg); e._fatal = true; return e; }',
    'var SHA256_K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];',
    'function sha256RawBytes(msgU8) {',
    '  var len = msgU8.length, paddedLen = Math.ceil((len + 9) / 64) * 64, buf = new Uint8Array(paddedLen);',
    '  buf.set(msgU8, 0); buf[len] = 0x80;',
    '  var dv = new DataView(buf.buffer); dv.setUint32(paddedLen - 8, Math.floor(len / 0x20000000), false); dv.setUint32(paddedLen - 4, (len << 3) >>> 0, false);',
    '  var h = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19], w = new Int32Array(64);',
    '  for (var off = 0; off < paddedLen; off += 64) {',
    '    for (var t = 0; t < 16; t++) w[t] = dv.getInt32(off + t * 4, false);',
    '    for (t = 16; t < 64; t++) { var w15 = w[t - 15], w2 = w[t - 2]; var s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3); var s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10); w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0; }',
    '    var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];',
    '    for (t = 0; t < 64; t++) { var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7)); var ch = (e & f) ^ (~e & g); var temp1 = (hh + S1 + ch + SHA256_K[t] + w[t]) | 0; var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10)); var maj = (a & b) ^ (a & c) ^ (b & c); var temp2 = (S0 + maj) | 0; hh = g; g = f; f = e; e = (d + temp1) | 0; d = c; c = b; b = a; a = (temp1 + temp2) | 0; }',
    '    h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0; h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;',
    '  }',
    '  var out = new Uint8Array(32), outDv = new DataView(out.buffer); for (var i = 0; i < 8; i++) outDv.setUint32(i * 4, h[i] >>> 0, false); return out;',
    '}',
    'function hmacSha256RawBytes(keyU8, msgU8) {',
    '  var k = keyU8.length > 64 ? sha256RawBytes(keyU8) : keyU8, inner = new Uint8Array(64 + msgU8.length), outer = new Uint8Array(96);',
    '  for (var i = 0; i < 64; i++) { var kb = i < k.length ? k[i] : 0; inner[i] = kb ^ 0x36; outer[i] = kb ^ 0x5c; }',
    '  inner.set(msgU8, 64); outer.set(sha256RawBytes(inner), 64); return sha256RawBytes(outer);',
    '}',
    'function bytesToLowerHex(u8) { var s = ""; for (var i = 0; i < u8.length; i++) s += (u8[i] & 0xFF).toString(16).padStart(2, "0"); return s; }',
    'function constTimeEqualBytes(a, b) { if (!a || !b || a.length !== b.length) return false; var diff = 0; for (var i = 0; i < a.length; i++) diff |= (a[i] ^ b[i]); return diff === 0; }',
    'async function unpackQzbk(bytes, report, v4KeyBytes) {',
    '  if (bytes.length < 8) throw makeFatal("无效的题库包（头部过短）");',
    '  var ver = bytes[4];',
    '  if (ver > CURRENT_BANK_VERSION) throw makeFatal("该题库包采用更高版本的题库格式(v" + ver + ")制作，当前应用版本较低无法解析，请先升级刷题壳后再导入");',
    '  if (ver === 4) {',
    '    if (bytes.length < 42 || bytes[7] !== 0x5A) throw makeFatal("QZBK v4 题库头部格式异常");',
    '    var tLen = bytes[6];',
    '    if (tLen < 1 || tLen > 64 || bytes.length < 40 + tLen) throw makeFatal("QZBK v4 租户标识长度异常");',
    '    var tenantId = new TextDecoder("utf-8").decode(bytes.subarray(8, 8 + tLen));',
    '    var iv4 = bytes.subarray(8 + tLen, 24 + tLen), tag4 = bytes.subarray(24 + tLen, 40 + tLen), ct4 = bytes.subarray(40 + tLen);',
    '    var keyU8 = v4KeyBytes instanceof Uint8Array ? v4KeyBytes : (Array.isArray(v4KeyBytes) ? new Uint8Array(v4KeyBytes) : null);',
    '    if (!keyU8 || keyU8.length !== 16) throw makeFatal("该题库属于【" + tenantId + "】专属加密包，当前客户端授权不匹配，无法导入");',
    '    if (ct4.length === 0 || ct4.length % 16 !== 0) throw makeFatal("QZBK v4 密文块对齐异常");',
    '    var expTag = hmacSha256RawBytes(keyU8, new TextEncoder().encode("QZBK4|" + tenantId + "|" + bytesToLowerHex(iv4))).subarray(0, 16);',
    '    if (!constTimeEqualBytes(expTag, tag4)) throw makeFatal("该题库属于【" + tenantId + "】专属加密包，当前客户端授权不匹配，无法导入");',
    '    return await aes128CbcDecrypt(ct4, keyU8, iv4, report);',
    '  }',
    '  if (ver === 3) {',
    '    if (bytes.length < 24) throw makeFatal("QZBK v3 题库数据异常（缺少 IV 向量）");',
    '    var iv = bytes.subarray(8, 24), ciphertext = bytes.subarray(24);',
    '    if (ciphertext.length % 16 !== 0) throw makeFatal("QZBK v3 密文块对齐异常");',
    '    return await aes128CbcDecrypt(ciphertext, BANK_KEY_V3, iv, report);',
    '  }',
    '  var payload = bytes.subarray(8), plain = new Uint8Array(payload.length);',
    '  for (var i = 0; i < payload.length; i++) {',
    '    plain[i] = payload[i] ^ BANK_KEY_V2[i % 32] ^ ((i * 7) & 0xFF);',
    '    if (i > 0 && i % 2097152 === 0 && report) report(10 + Math.round((i / payload.length) * 40), "正在后台解码题库…", false);',
    '  }',
    '  return plain;',
    '}',
    'function decodeName(u8, off, len, flags) {',
    '  var slice = u8.subarray(off, off + len);',
    '  if (flags & 0x0800) return new TextDecoder("utf-8").decode(slice);',
    '  try { return new TextDecoder("utf-8", { fatal: true }).decode(slice); } catch (_) {',
    '    try { return new TextDecoder("gbk").decode(slice); } catch (e) { return new TextDecoder("utf-8").decode(slice); }',
    '  }',
    '}',
    'function readZip(u8) {',
    '  if (u8.length < 22) throw makeFatal("无效的 ZIP 压缩包（文件过短）");',
    '  var MAX_ZIP_ENTRY_BYTES = 128 * 1024 * 1024, MAX_ZIP_TOTAL_BYTES = 256 * 1024 * 1024, MAX_ZIP_ENTRIES = 50000;',
    '  var dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);',
    '  var eocd = -1, scanStart = Math.max(0, u8.length - 66000);',
    '  for (var i = u8.length - 22; i >= scanStart; i--) {',
    '    if (dv.getUint32(i, true) === 0x06054b50 && i + 22 + dv.getUint16(i + 20, true) === u8.length) { eocd = i; break; }',
    '  }',
    '  if (eocd < 0) throw makeFatal("不是有效的 ZIP 文件（找不到目录结尾）");',
    '  var entryCount = dv.getUint16(eocd + 10, true), cdSize = dv.getUint32(eocd + 12, true), cdOffset = dv.getUint32(eocd + 16, true);',
    '  if (entryCount === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) throw makeFatal("暂不支持 ZIP64 扩展头压缩包，请使用标准 ZIP 重新打包");',
    '  if (entryCount > MAX_ZIP_ENTRIES) throw makeFatal("ZIP 条目数量超过安全上限");',
    '  if (cdOffset > u8.length || cdOffset + cdSize > eocd) throw makeFatal("ZIP 中央目录偏移越界，文件已损坏");',
    '  var files = new Map(), p = cdOffset, totalUncomp = 0;',
    '  for (var n = 0; n < entryCount; n++) {',
    '    if (p + 46 > u8.length) throw makeFatal("ZIP 中央目录记录截断，文件已损坏");',
    '    if (dv.getUint32(p, true) !== 0x02014b50) break;',
    '    var flags = dv.getUint16(p + 8, true);',
    '    if (flags & 0x0001) throw makeFatal("暂不支持加密 ZIP 压缩包，请去除密码后重新导入");',
    '    var method = dv.getUint16(p + 10, true), crc = dv.getUint32(p + 16, true);',
    '    var compSize = dv.getUint32(p + 20, true), uncompSize = dv.getUint32(p + 24, true);',
    '    var nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);',
    '    var localOff = dv.getUint32(p + 42, true);',
    '    if (compSize === 0xFFFFFFFF || uncompSize === 0xFFFFFFFF || localOff === 0xFFFFFFFF) throw makeFatal("暂不支持 ZIP64 扩展头压缩包，请使用标准 ZIP 重新打包");',
    '    if (uncompSize > MAX_ZIP_ENTRY_BYTES) throw makeFatal("ZIP 单文件声明体积超过 128MB 安全上限");',
    '    totalUncomp += uncompSize;',
    '    if (totalUncomp > MAX_ZIP_TOTAL_BYTES) throw makeFatal("ZIP 解压总大小超过 256MB 安全上限（防解压炸弹拦截）");',
    '    if (p + 46 + nameLen > u8.length) throw makeFatal("ZIP 文件名偏移越界");',
    '    var name = decodeName(u8, p + 46, nameLen, flags);',
    '    p += 46 + nameLen + extraLen + commentLen;',
    '    if (!name || name.endsWith("/")) continue;',
    '    if (method !== 0 && method !== 8) throw makeFatal("不支持的 ZIP 压缩算法 (method=" + method + ")，请使用标准 STORE/DEFLATE 压缩");',
    '    if (localOff + 30 > u8.length) throw makeFatal("ZIP 本地文件头越界：" + name);',
    '    if (dv.getUint32(localOff, true) !== 0x04034b50) continue;',
    '    var lNameLen = dv.getUint16(localOff + 26, true), lExtraLen = dv.getUint16(localOff + 28, true);',
    '    var dataStart = localOff + 30 + lNameLen + lExtraLen;',
    '    if (dataStart < localOff || dataStart + compSize > u8.length) throw makeFatal("ZIP 压缩数据体越界：" + name);',
    '    files.set(name.replace(/\\\\/g, "/"), { method: method, raw: u8.subarray(dataStart, dataStart + compSize), crc: crc, uncompSize: uncompSize });',
    '  }',
    '  return files;',
    '}',
    'async function inflate(raw, uncompSize, crc) {',
    '  if (typeof DecompressionStream === "undefined") throw new Error("WORKER_NO_DECOMPRESSION_STREAM");',
    '  var MAX_ZIP_ENTRY_BYTES = 128 * 1024 * 1024;',
    '  var format = "deflate-raw", payload = raw;',
    '  try { new DecompressionStream("deflate-raw"); } catch (e) {',
    '    format = "gzip";',
    '    var wrapped = new Uint8Array(raw.length + 18);',
    '    var head = [0x1f,0x8b,0x08,0x00,0,0,0,0,0x00,0xff];',
    '    for (var i = 0; i < 10; i++) wrapped[i] = head[i];',
    '    wrapped.set(raw, 10);',
    '    var dv = new DataView(wrapped.buffer);',
    '    dv.setUint32(10 + raw.length, (crc || 0) >>> 0, true);',
    '    dv.setUint32(14 + raw.length, (uncompSize || 0) >>> 0, true);',
    '    payload = wrapped;',
    '  }',
    '  var ds = new DecompressionStream(format);',
    '  var stream = new Blob([payload]).stream().pipeThrough(ds);',
    '  if (stream && typeof stream.getReader === "function") {',
    '    var reader = stream.getReader();',
    '    var chunks = [], total = 0;',
    '    while (true) {',
    '      var step = await reader.read();',
    '      if (step.done) break;',
    '      var val = step.value;',
    '      if (!val || !val.byteLength) continue;',
    '      total += val.byteLength;',
    '      if (total > MAX_ZIP_ENTRY_BYTES) {',
    '        try { await reader.cancel(); } catch (_) {}',
    '        throw makeFatal("ZIP 单文件解压体积超过 128MB 安全上限（防解压炸弹拦截）");',
    '      }',
    '      chunks.push(val);',
    '    }',
    '    var out = new Uint8Array(total), off = 0;',
    '    for (var ci = 0; ci < chunks.length; ci++) { out.set(chunks[ci], off); off += chunks[ci].byteLength; }',
    '    return out;',
    '  }',
    '  var buf = await new Response(stream).arrayBuffer();',
    '  if (buf.byteLength > MAX_ZIP_ENTRY_BYTES) throw makeFatal("ZIP 单文件解压体积超过 128MB 安全上限（防解压炸弹拦截）");',
    '  return new Uint8Array(buf);',
    '}',
    'function pickAny(obj, keys) { for (var i = 0; i < keys.length; i++) { var k = keys[i]; if (obj && obj[k] !== undefined && obj[k] !== null && obj[k] !== "") return obj[k]; } return undefined; }',
    'function normWorkerImgPath(src) {',
    '  var s = String(src || "").trim().replace(/\\\\/g, "/");',
    '  try { s = decodeURIComponent(s); } catch (_) {}',
    '  return s.replace(/\\\\/g, "/").replace(/^[.\\/]+/, "").toLowerCase();',
    '}',
    'function collectReferencedImages(parsedJson, byPath, byName) {',
    '  var imgRe = /<img\\b[^>]*?\\ssrc\\s*=\\s*(?:"[^"]*"|\'[^\']*\')[^>]*?>/gi;',
    '  var srcRe = /\\ssrc\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')/i;',
    '  var chosen = new Map();',
    '  function scanHtml(val) {',
    '    if (typeof val !== "string" || val.indexOf("<") === -1) return;',
    '    var matches = val.match(imgRe);',
    '    if (!matches) return;',
    '    for (var i = 0; i < matches.length; i++) {',
    '      var m = matches[i].match(srcRe);',
    '      var pickedSrc = m ? (m[1] !== undefined ? m[1] : m[2]) : "";',
    '      if (!pickedSrc) continue;',
    '      var rawSrc = String(pickedSrc).trim();',
    '      if (/^(?:data:|https?:|blob:)/i.test(rawSrc)) continue;',
    '      var key = normWorkerImgPath(rawSrc);',
    '      var rec = byPath.get(key) || byName.get(key.split("/").pop());',
    '      if (rec && !chosen.has(rec.normName)) chosen.set(rec.normName, rec);',
    '    }',
    '  }',
    '  scanHtml(pickAny(parsedJson, ["description", "简介", "说明", "desc"]));',
    '  var qList = pickAny(parsedJson, ["questions", "题目", "题库", "items", "list", "data"]);',
    '  if (Array.isArray(qList)) {',
    '    for (var qi = 0; qi < qList.length; qi++) {',
    '      var q = qList[qi];',
    '      if (!q || typeof q !== "object") continue;',
    '      scanHtml(pickAny(q, ["question", "questionHtml", "stem", "title", "题干", "题目", "content", "text"]));',
    '      scanHtml(pickAny(q, ["analysis", "解析", "答案解析", "详解", "解释", "explanation", "explain"]));',
    '      var opts = pickAny(q, ["options", "选项", "choices", "opts", "answers"]);',
    '      if (Array.isArray(opts)) {',
    '        for (var oi = 0; oi < opts.length; oi++) {',
    '          var o = opts[oi];',
    '          if (typeof o === "string") scanHtml(o);',
    '          else if (o && typeof o === "object") scanHtml(pickAny(o, ["text", "content", "value", "option", "t"]));',
    '        }',
    '      } else if (opts && typeof opts === "object") {',
    '        var oKeys = Object.keys(opts);',
    '        for (var ok = 0; ok < oKeys.length; ok++) scanHtml(opts[oKeys[ok]]);',
    '      }',
    '    }',
    '  }',
    '  return Array.from(chosen.values());',
    '}',
    'function buildPrebuiltSearchIndexW(parsedJson, reportFn) {',
    '  try {',
    '    var qList = Array.isArray(parsedJson) ? parsedJson : pickAny(parsedJson, ["questions", "题目", "题库", "items", "list", "data"]);',
    '    if (!Array.isArray(qList) || qList.length === 0) return null;',
    '    function stripHtmlPlainW(html) {',
    '      if (!html) return "";',
    '      return String(html).replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\\s+/g, " ").trim();',
    '    }',
    '    function stemEnglishTokenW(w) {',
    '      if (w.length <= 3) return w;',
    '      if (w.endsWith("ing") && w.length > 5) return w.slice(0, -3);',
    '      if (w.endsWith("ies") && w.length > 4) return w.slice(0, -3) + "y";',
    '      if (w.endsWith("ed") && w.length > 4) return w.slice(0, -2);',
    '      if (w.endsWith("es") && w.length > 4) return w.slice(0, -2);',
    '      if (w.endsWith("s") && !w.endsWith("ss") && w.length > 3) return w.slice(0, -1);',
    '      return w;',
    '    }',
    '    function tokenizeW(rawText) {',
    '      var s = String(rawText || "").toLowerCase();',
    '      if (!s) return [];',
    '      var set = new Set();',
    '      var enMatches = s.match(/[a-z0-9]{2,32}/g);',
    '      if (enMatches) {',
    '        for (var ei = 0; ei < enMatches.length; ei++) {',
    '          var tok = enMatches[ei];',
    '          set.add(tok);',
    '          var stemmed = stemEnglishTokenW(tok);',
    '          if (stemmed !== tok) set.add(stemmed);',
    '        }',
    '      }',
    '      var zhRuns = s.match(/[\\u4e00-\\u9fff]+/g);',
    '      if (zhRuns) {',
    '        for (var zi = 0; zi < zhRuns.length; zi++) {',
    '          var run = zhRuns[zi];',
    '          if (run.length === 1) set.add(run);',
    '          else { for (var zk = 0; zk < run.length - 1; zk++) set.add(run.slice(zk, zk + 2)); }',
    '        }',
    '      }',
    '      return Array.from(set);',
    '    }',
    '    var docs = new Array(qList.length);',
    '    var postings = Object.create(null);',
    '    for (var qi = 0; qi < qList.length; qi++) {',
    '      var q = qList[qi];',
    '      if (!q || typeof q !== "object") q = { question: String(q || "") };',
    '      var stem = stripHtmlPlainW(pickAny(q, ["question", "questionHtml", "stem", "title", "题干", "题目", "content", "text"]) || "");',
    '      var rawOpts = pickAny(q, ["options", "选项", "choices", "opts", "answers"]);',
    '      var optsStr = "";',
    '      if (Array.isArray(rawOpts)) {',
    '        var optParts = [];',
    '        for (var oi = 0; oi < rawOpts.length; oi++) {',
    '          var o = rawOpts[oi];',
    '          if (typeof o === "string") optParts.push(stripHtmlPlainW(o));',
    '          else if (o && typeof o === "object") optParts.push(stripHtmlPlainW(pickAny(o, ["text", "content", "value", "option", "t", "label"]) || ""));',
    '        }',
    '        optsStr = optParts.join(" ");',
    '      } else if (rawOpts && typeof rawOpts === "object") {',
    '        var oKeys = Object.keys(rawOpts).sort();',
    '        var optParts2 = [];',
    '        for (var ok = 0; ok < oKeys.length; ok++) optParts2.push(stripHtmlPlainW(rawOpts[oKeys[ok]]));',
    '        optsStr = optParts2.join(" ");',
    '      }',
    '      var ana = stripHtmlPlainW(pickAny(q, ["analysis", "解析", "答案解析", "详解", "解释", "explanation", "explain"]) || "");',
    '      var trans = stripHtmlPlainW(pickAny(q, ["translation", "trans", "cn", "译文", "题干翻译", "中文翻译", "汉译", "翻译", "zh", "questionTranslation", "translationZh", "chinese"]) || "");',
    '      var fullText = (stem + " " + optsStr + " " + ana + " " + trans).trim();',
    '      var snippet = (stem + (optsStr ? "  " + optsStr : "")).slice(0, 180);',
    '      var qidVal = pickAny(q, ["id", "qid", "questionId"]);',
    '      var chTitle = pickAny(q, ["chapterTitle", "chapter", "章节", "章节名"]) || "";',
    '      docs[qi] = [String(qidVal != null ? qidVal : qi), String(chTitle), snippet];',
    '      var tokens = tokenizeW(fullText);',
    '      for (var ti = 0; ti < tokens.length; ti++) {',
    '        var tok = tokens[ti];',
    '        var arr = postings[tok];',
    '        if (!arr) postings[tok] = [qi];',
    '        else if (arr[arr.length - 1] !== qi) arr.push(qi);',
    '      }',
    '      if (reportFn && qList.length >= 400 && (qi & 255) === 255) {',
    '        reportFn(88 + Math.round(((qi + 1) / qList.length) * 6), "正在后台构建极速检索索引 (" + (qi + 1) + "/" + qList.length + ")…", false);',
    '      }',
    '    }',
    '    return { version: 1, docs: docs, postings: postings };',
    '  } catch (_) { return null; }',
    '}',
    'self.onmessage = async function (ev) {',
    '  var data = (ev && ev.data) ? ev.data : {};',
    '  if (data.type === "ping") { self.postMessage({ type: "pong" }); return; }',
    '  if (data.type === "buildIndex") { self.postMessage({ type: "done", searchIndex: buildPrebuiltSearchIndexW(data.parsedJson, null) }); return; }',
    '  var origBuffer = data.buffer;',
    '  if (!origBuffer) { self.postMessage({ type: "error", message: "无效的导入缓冲区" }); return; }',
    '  var bytes = new Uint8Array(origBuffer, data.byteOffset || 0, data.byteLength || origBuffer.byteLength);',
    '  var extractImages = data.extractImages !== false;',
    '  var lastReportTs = 0;',
    '  function report(pct, text, force) {',
    '    var now = Date.now();',
    '    if (!force && now - lastReportTs < 45) return;',
    '    lastReportTs = now;',
    '    try { self.postMessage({ type: "progress", pct: pct, text: text }); } catch (_) {}',
    '  }',
    '  try {',
    '    var zipBytes = bytes;',
    '    if (isQzbk(bytes)) {',
    '      report(10, "正在后台解密题库数据…", true);',
    '      zipBytes = await unpackQzbk(bytes, report, data.v4KeyBytes);',
    '    }',
    '    var head = zipBytes.length > 4 ? String.fromCharCode(zipBytes[0], zipBytes[1]) : "";',
    '    if (head === "PK") {',
    '      report(55, "正在后台解析压缩包目录…", true);',
    '      var files = readZip(zipBytes);',
    '      var jsonNames = [];',
    '      for (var entry of files.keys()) { if (/\\.json$/i.test(entry) && entry.indexOf("/") === -1 && !/^(?:deep_analysis|ai_analysis)\\.json$/i.test(entry)) jsonNames.push(entry); }',
    '      var preferred = jsonNames.find(function (n) { return /^bank\\.json$/i.test(n); }) || jsonNames.find(function (n) { return /^(题库|题库包|manifest|questions)\\.json$/i.test(n); }) || (jsonNames.length === 1 ? jsonNames[0] : null);',
    '      if (!preferred) throw makeFatal("题库包里没有找到 bank.json（需放在压缩包根目录）。普通附件请先在本机解压，再单独选择文档");',
    '      var jsonEnt = files.get(preferred);',
    '      var jsonBytes = jsonEnt.method === 8 ? await inflate(jsonEnt.raw, jsonEnt.uncompSize, jsonEnt.crc) : jsonEnt.raw;',
    '      var text = new TextDecoder("utf-8").decode(jsonBytes);',
    '      report(68, "正在后台整理题目与章节…", true);',
    '      var parsedJson;',
    '      try { parsedJson = JSON.parse(text.replace(/^\\uFEFF/, "")); } catch (jErr) { throw makeFatal("题库包内的 bank.json 格式损坏，无法解析：" + (jErr && jErr.message ? jErr.message : "未知语法错误")); }',
    '      if (!parsedJson || typeof parsedJson !== "object") throw makeFatal("题库包内的 bank.json 根节点必须是合法的 JSON 对象");',
    '      if (parsedJson && typeof parsedJson === "object") {',
    '        var daName = null;',
    '        for (var dEntry of files.keys()) { if (/^(?:deep_analysis|ai_analysis)\\.json$/i.test(dEntry.split("/").pop())) { daName = dEntry; break; } }',
    '        if (daName) {',
    '          try {',
    '            var daEnt = files.get(daName);',
    '            var daBytes = daEnt.method === 8 ? await inflate(daEnt.raw, daEnt.uncompSize, daEnt.crc) : daEnt.raw;',
    '            var daObj = JSON.parse(new TextDecoder("utf-8").decode(daBytes).replace(/^\\uFEFF/, ""));',
    '            var daMap = (daObj && daObj.entries && typeof daObj.entries === "object" && !Array.isArray(daObj.entries)) ? daObj.entries : ((daObj && daObj.items && typeof daObj.items === "object" && !Array.isArray(daObj.items)) ? daObj.items : daObj);',
    '            var daBankId = (daObj && daObj.bankId) ? String(daObj.bankId) : "";',
    '            var daQList = pickAny(parsedJson, ["questions", "题目", "题库", "items", "list", "data"]);',
    '            if (daMap && typeof daMap === "object" && Array.isArray(daQList)) {',
    '              for (var qi = 0; qi < daQList.length; qi++) {',
    '                var qq = daQList[qi];',
    '                if (!qq || pickAny(qq, ["deepAnalysis", "aiAnalysis", "ai_analysis", "deep_analysis", "深度解析"])) continue;',
    '                var qidVal = pickAny(qq, ["id", "qid", "questionId"]);',
    '                var qidKey = qidVal != null ? String(qidVal) : "";',
    '                var daHitKey = "";',
    '                if (qidKey && Object.prototype.hasOwnProperty.call(daMap, qidKey) && daMap[qidKey]) daHitKey = qidKey;',
    '                else if (daBankId && qidKey && Object.prototype.hasOwnProperty.call(daMap, daBankId + ":" + qidKey) && daMap[daBankId + ":" + qidKey]) daHitKey = daBankId + ":" + qidKey;',
    '                if (daHitKey) {',
    '                  var daRawVal = daMap[daHitKey];',
    '                  if (typeof daRawVal === "string") qq.deepAnalysis = daRawVal;',
    '                  else if (daRawVal && typeof daRawVal === "object") {',
    '                    if (daRawVal.summary || daRawVal.examPoint || daRawVal.correctReason || daRawVal.optionAnalysis || daRawVal.pitfalls || daRawVal.principle || daRawVal.plainExplanation) qq.deepAnalysis = daRawVal;',
    '                    else qq.deepAnalysis = String(daRawVal.content || daRawVal.explanation || "");',
    '                  }',
    '                }',
    '              }',
    '            }',
    '          } catch (_) {}',
    '        }',
    '      }',
    '      var byPath = new Map(), byName = new Map();',
    '      for (var pair of files) {',
    '        var fname = pair[0], fent = pair[1];',
    '        if (/^__MACOSX\\//i.test(fname) || /(^|\\/)\\._/.test(fname)) continue;',
    '        var dot = fname.lastIndexOf(".");',
    '        var ext = dot >= 0 ? fname.slice(dot + 1).toLowerCase() : "";',
    '        if (!IMAGE_EXT_MIME[ext]) continue;',
    '        var normName = fname.toLowerCase();',
    '        var rec = { ent: fent, ext: ext, normName: normName };',
    '        byPath.set(normName, rec);',
    '        byName.set(normName.split("/").pop(), rec);',
    '      }',
    '      var images = [], transfer = [];',
    '      if (byPath.size > 0 && extractImages) {',
    '        report(75, "正在后台无损提取题目插图…", true);',
    '        var targets = collectReferencedImages(parsedJson, byPath, byName);',
    '        for (var ti = 0; ti < targets.length; ti++) {',
    '          var trec = targets[ti];',
    '          var imgBytes = trec.ent.method === 8 ? await inflate(trec.ent.raw, trec.ent.uncompSize, trec.ent.crc) : trec.ent.raw;',
    '          var outBuf = (imgBytes.byteOffset === 0 && imgBytes.byteLength === imgBytes.buffer.byteLength && imgBytes.buffer !== origBuffer && imgBytes.buffer !== zipBytes.buffer) ? imgBytes.buffer : imgBytes.slice().buffer;',
    '          images.push({ normName: trec.normName, ext: trec.ext, mime: IMAGE_EXT_MIME[trec.ext] || "image/png", crc: trec.ent.crc || 0, crcValid: (!trec.ent.crc || crc32(imgBytes) === trec.ent.crc), buffer: outBuf });',
    '          transfer.push(outBuf);',
    '          report(75 + Math.round(((ti + 1) / Math.max(1, targets.length)) * 15), "正在后台提取插图 (" + (ti + 1) + "/" + targets.length + ")…", ti + 1 === targets.length);',
    '        }',
    '      }',
    '      report(88, "正在后台构建极速检索索引…", true);',
    '      var searchIndex = buildPrebuiltSearchIndexW(parsedJson, report);',
    '      self.postMessage({ type: "done", isZip: true, parsedJson: parsedJson, hasZipImages: byPath.size > 0, images: images, searchIndex: searchIndex }, transfer);',
    '      return;',
    '    }',
    '    var plainText = new TextDecoder("utf-8").decode(zipBytes);',
    '    report(68, "正在后台整理题库结构…", true);',
    '    var plainJson;',
    '    try { plainJson = JSON.parse(plainText.replace(/^\\uFEFF/, "")); } catch (pErr) { throw makeFatal("题库文件格式损坏，无法解析为 JSON：" + (pErr && pErr.message ? pErr.message : "未知语法错误")); }',
    '    if (!plainJson || typeof plainJson !== "object") throw makeFatal("题库 JSON 根节点必须是合法的 JSON 对象");',
    '    report(82, "正在后台构建极速检索索引…", true);',
    '    var plainSearchIndex = buildPrebuiltSearchIndexW(plainJson, report);',
    '    self.postMessage({ type: "done", isZip: false, parsedJson: plainJson, hasZipImages: false, images: [], searchIndex: plainSearchIndex });',
    '  } catch (err) {',
    '    if (err && err._fatal) {',
    '      self.postMessage({ type: "error", message: err.message || "题库解析失败" });',
    '    } else {',
    '      var xfer = (data.ownedBuffer && origBuffer) ? [origBuffer] : [];',
    '      try { self.postMessage({ type: "fallback", reason: (err && err.message) ? err.message : String(err), origBuffer: data.ownedBuffer ? origBuffer : null }, xfer); }',
    '      catch (_) { self.postMessage({ type: "fallback", reason: (err && err.message) ? err.message : String(err), origBuffer: null }); }',
    '    }',
    '  }',
    '};'
  ];

  /**
   * 构造完全自包含的导入 Worker 源码字符串（不引用外层闭包，确保经 VMP 加壳后仍可安全执行）。
   * @returns {string} Web Worker 可执行源码
   */
  function _buildImportWorkerSource() {
    return IMPORT_WORKER_LINES.join('\n');
  }

  let _workerVerified = null; // null=未探测 true=可用 false=受限禁用

  /**
   * 尝试将字节流的解密、ZIP 解压与图片无损提取放入独立 Web Worker 后台线程执行。
   * 首次运行前先执行无载荷 ping/pong 握手探活，确保在任何 file:// 或 CSP 受限 WebView 下都不会误 detach 原缓冲区。
   * @param {Uint8Array} bytes 原始文件字节
   * @param {string} filename 文件名
   * @param {Function} [onProgress] 进度回调
   * @param {Object} [options] 配置（如 transferable: true 允许零拷贝转移整块 buffer）
   * @returns {Promise<{status:'done'|'fallback', data?:Object, restoredBytes?:Uint8Array}>}
   */
  async function parseBytesInWorker(bytes, filename, onProgress, options) {
    if (_workerVerified === false || typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return { status: 'fallback', restoredBytes: bytes };
    }
    const opts = options || {};
    const canTransferOrig = Boolean(
      opts.transferable === true
      && bytes instanceof Uint8Array
      && bytes.buffer
      && bytes.byteOffset === 0
      && bytes.byteLength === bytes.buffer.byteLength
    );
    let workerUrl = null;
    let worker = null;
    let pingTimer = null;
    const sendLen = bytes.byteLength;
    try {
      const workerBlob = new Blob([_buildImportWorkerSource()], { type: 'application/javascript' });
      workerUrl = URL.createObjectURL(workerBlob);
      worker = new Worker(workerUrl);

      const dispatchPayload = () => {
        const sendBuf = canTransferOrig ? bytes.buffer : bytes.slice().buffer;
        worker.postMessage({
          type: 'run',
          buffer: sendBuf,
          byteOffset: 0,
          byteLength: sendLen,
          filename: filename || '题库包',
          extractImages: true,
          ownedBuffer: canTransferOrig,
          v4KeyBytes: options && options.v4KeyBytes ? Array.from(options.v4KeyBytes) : null
        }, [sendBuf]);
      };

      return await new Promise((resolve, reject) => {
        let settled = false;
        let payloadSent = false;
        let parseTimer = null;
        const PARSE_TIMEOUT_MS = 90000;
        const clearParseTimer = () => {
          if (parseTimer) { clearTimeout(parseTimer); parseTimer = null; }
        };
        const resetParseTimer = () => {
          clearParseTimer();
          parseTimer = setTimeout(() => {
            if (settled) return;
            if (worker) { try { worker.terminate(); } catch (_) {} }
            const tErr = new Error('后台解析题库超时（90秒无响应）');
            if (!canTransferOrig || (bytes.buffer && bytes.buffer.byteLength > 0)) {
              tErr._workerFatal = true;
            } else {
              tErr._workerDetached = true;
            }
            finish(reject, tErr);
          }, PARSE_TIMEOUT_MS);
        };
        const finish = (fn, val) => {
          if (settled) return;
          settled = true;
          if (pingTimer) { clearTimeout(pingTimer); pingTimer = null; }
          clearParseTimer();
          fn(val);
        };
        worker.onmessage = (ev) => {
          const msg = ev && ev.data ? ev.data : {};
          if (msg.type === 'pong') {
            if (pingTimer) { clearTimeout(pingTimer); pingTimer = null; }
            _workerVerified = true;
            if (!payloadSent) {
              payloadSent = true;
              try {
                resetParseTimer();
                dispatchPayload();
              } catch (postErr) {
                finish(resolve, { status: 'fallback', restoredBytes: bytes });
              }
            }
            return;
          }
          if (msg.type === 'progress') {
            if (payloadSent) resetParseTimer();
            if (typeof onProgress === 'function') {
              try { onProgress(msg.pct, msg.text); } catch (_) {}
            }
            return;
          }
          if (msg.type === 'done') {
            _workerVerified = true;
            finish(resolve, { status: 'done', data: msg });
            return;
          }
          if (msg.type === 'fallback') {
            if (!msg.origBuffer && canTransferOrig && (!bytes.buffer || bytes.buffer.byteLength === 0)) {
              const fbErr = new Error('后台解析回退且原缓冲区已脱管（' + (msg.reason || 'transfer_failed') + '）');
              fbErr._workerDetached = true;
              finish(resolve, { status: 'detached_fallback', error: fbErr });
              return;
            }
            const restored = msg.origBuffer ? new Uint8Array(msg.origBuffer) : bytes;
            finish(resolve, { status: 'fallback', restoredBytes: restored });
            return;
          }
          if (msg.type === 'error') {
            const fatalErr = new Error(msg.message || '题库解析失败');
            fatalErr._workerFatal = true;
            finish(reject, fatalErr);
          }
        };
        worker.onerror = (ev) => {
          if (!payloadSent) {
            _workerVerified = false;
            finish(resolve, { status: 'fallback', restoredBytes: bytes });
            return;
          }
          if (canTransferOrig && (!bytes.buffer || bytes.buffer.byteLength === 0)) {
            const crashErr = new Error('后台解析线程初始化受限（' + (ev && ev.message ? ev.message : 'Worker 异常') + '）');
            crashErr._workerDetached = true;
            finish(resolve, { status: 'detached_fallback', error: crashErr });
            return;
          }
          finish(resolve, { status: 'fallback', restoredBytes: bytes });
        };

        if (_workerVerified === true) {
          payloadSent = true;
          resetParseTimer();
          dispatchPayload();
        } else {
          // 首次运行先无载荷探活，确认 Worker 脚本可装载且通讯正常后再 transfer 转移大包
          pingTimer = setTimeout(() => {
            if (!payloadSent) {
              _workerVerified = false;
              finish(resolve, { status: 'fallback', restoredBytes: bytes });
            }
          }, 1500);
          worker.postMessage({ type: 'ping' });
        }
      });
    } catch (e) {
      if (e && e._workerFatal) throw e;
      if (canTransferOrig && bytes instanceof Uint8Array && bytes.buffer && bytes.buffer.byteLength === 0) {
        const detErr = e || new Error('后台解析缓冲区不可用');
        detErr._workerDetached = true;
        return { status: 'detached_fallback', error: detErr };
      }
      _workerVerified = false;
      return { status: 'fallback', restoredBytes: bytes };
    } finally {
      if (pingTimer) { try { clearTimeout(pingTimer); } catch (_) {} }
      if (worker) { try { worker.terminate(); } catch (_) {} }
      if (workerUrl) { try { URL.revokeObjectURL(workerUrl); } catch (_) {} }
    }
  }

