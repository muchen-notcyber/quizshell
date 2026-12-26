// [分片→shell_importer.js] .bank 题库包格式 v2/v3/v4（多租户派生密钥、AES-128-CBC、HMAC）解包｜只改分片；改完 npm run build:parts
  // ================= 题库包格式 (v2/v3/v4 多租户加密格式) =================
  const BANK_MAGIC = [0x51, 0x5A, 0x42, 0x4B]; // "QZBK"
  const CURRENT_BANK_VERSION = 4;
  const BANK_KEY_V2 = [
    0x73, 0x77, 0x21, 0x62, 0x61, 0x6E, 0x6B, 0x5F, 0x76, 0x32, 0x5F, 0x71, 0x75, 0x69, 0x7A, 0x73,
    0x68, 0x65, 0x6C, 0x6C, 0x5F, 0x32, 0x30, 0x32, 0x36, 0x5F, 0x73, 0x65, 0x63, 0x75, 0x72, 0x65
  ]; // "sw!bank_v2_quizshell_2026_secure"
  const BANK_KEY_V3 = [
    0x51, 0x7A, 0x62, 0x6B, 0x5F, 0x73, 0x65, 0x63, 0x75, 0x72, 0x65, 0x5F, 0x32, 0x30, 0x32, 0x36
  ]; // "Qzbk_secure_2026"

  function isQzbk(bytes) {
    if (!bytes || bytes.length < 8) return false;
    return bytes[0] === BANK_MAGIC[0] && bytes[1] === BANK_MAGIC[1] &&
           bytes[2] === BANK_MAGIC[2] && bytes[3] === BANK_MAGIC[3];
  }

  // 预计算 GF(2^8) 乘法查找表，彻底杜绝单 block 上千次内部循环
  function makeMulTable(b) {
    const t = new Uint8Array(256);
    for (let a = 0; a < 256; a++) {
      let p = 0, aa = a, bb = b;
      for (let c = 0; c < 8; c++) {
        if (bb & 1) p ^= aa;
        const hi = aa & 0x80;
        aa = (aa << 1) & 0xFF;
        if (hi) aa ^= 0x1B;
        bb >>= 1;
      }
      t[a] = p;
    }
    return t;
  }
  const m0e = makeMulTable(0x0e);
  const m0b = makeMulTable(0x0b);
  const m0d = makeMulTable(0x0d);
  const m09 = makeMulTable(0x09);

  const Sbox = new Uint8Array([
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
  const InvSbox = new Uint8Array(256);
  for (let i = 0; i < 256; i++) InvSbox[Sbox[i]] = i;

  // 纯 JS / WebCrypto 双模混合 AES-128-CBC 引擎（硬件加速优先，纯 JS 查表异步兜底，绝不卡死主线程）
  async function aes128CbcDecrypt(ciphertext, keyBytes, ivBytes, onProgress) {
    // 优先级 1：Web Crypto API 硬件加速原生解密（15ms 秒级解包）
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.importKey === 'function') {
      try {
        const key = await crypto.subtle.importKey(
          'raw',
          new Uint8Array(keyBytes),
          { name: 'AES-CBC' },
          false,
          ['decrypt']
        );
        const decBuf = await crypto.subtle.decrypt(
          { name: 'AES-CBC', iv: new Uint8Array(ivBytes) },
          key,
          ciphertext
        );
        return new Uint8Array(decBuf);
      } catch (e) {
        if (e && e.name === 'OperationError') {
          throw new Error('AES 解密校验失败：题库密钥不匹配或文件已损坏');
        }
        console.warn('[shell] Web Crypto 硬件解密不可用，平滑回落至高性能纯 JS 异步查表引擎:', e);
      }
    }

    // 优先级 2：纯 JS 高性能查表 + 异步分块让出事件循环（杜绝 ANR 和主线程冻结）
    const w = new Uint32Array(44);
    for (let i = 0; i < 4; i++) {
      w[i] = (keyBytes[4*i] << 24) | (keyBytes[4*i+1] << 16) | (keyBytes[4*i+2] << 8) | keyBytes[4*i+3];
    }
    const Rcon = [0x01000000, 0x02000000, 0x04000000, 0x08000000, 0x10000000, 0x20000000, 0x40000000, 0x80000000, 0x1b000000, 0x36000000];
    for (let i = 4; i < 44; i++) {
      let temp = w[i - 1];
      if (i % 4 === 0) {
        temp = ((temp << 8) | (temp >>> 24)) >>> 0;
        temp = (Sbox[(temp >>> 24) & 0xFF] << 24) |
               (Sbox[(temp >>> 16) & 0xFF] << 16) |
               (Sbox[(temp >>> 8) & 0xFF] << 8) |
               Sbox[temp & 0xFF];
        temp ^= Rcon[(i / 4) - 1];
      }
      w[i] = (w[i - 4] ^ temp) >>> 0;
    }

    function invCipherFast(s) {
      for (let c = 0; c < 4; c++) {
        const k = w[40 + c];
        s[c*4] ^= (k >>> 24) & 0xFF;
        s[c*4+1] ^= (k >>> 16) & 0xFF;
        s[c*4+2] ^= (k >>> 8) & 0xFF;
        s[c*4+3] ^= k & 0xFF;
      }
      for (let round = 9; round >= 1; round--) {
        const t1 = s[13], t2 = s[10], t3 = s[7];
        s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t1;
        s[10] = s[2]; s[2] = t2;
        const t6 = s[14]; s[14] = s[6]; s[6] = t6;
        s[7] = s[11]; s[11] = s[15]; s[15] = s[3]; s[3] = t3;
        for (let i = 0; i < 16; i++) s[i] = InvSbox[s[i]];
        for (let c = 0; c < 4; c++) {
          const k = w[round*4 + c];
          s[c*4] ^= (k >>> 24) & 0xFF;
          s[c*4+1] ^= (k >>> 16) & 0xFF;
          s[c*4+2] ^= (k >>> 8) & 0xFF;
          s[c*4+3] ^= k & 0xFF;
        }
        for (let c = 0; c < 4; c++) {
          const i0 = c * 4, i1 = i0 + 1, i2 = i0 + 2, i3 = i0 + 3;
          const s0 = s[i0], s1 = s[i1], s2 = s[i2], s3 = s[i3];
          s[i0] = m0e[s0] ^ m0b[s1] ^ m0d[s2] ^ m09[s3];
          s[i1] = m09[s0] ^ m0e[s1] ^ m0b[s2] ^ m0d[s3];
          s[i2] = m0d[s0] ^ m09[s1] ^ m0e[s2] ^ m0b[s3];
          s[i3] = m0b[s0] ^ m0d[s1] ^ m09[s2] ^ m0e[s3];
        }
      }
      const t1 = s[13], t2 = s[10], t3 = s[7];
      s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t1;
      s[10] = s[2]; s[2] = t2;
      const t6 = s[14]; s[14] = s[6]; s[6] = t6;
      s[7] = s[11]; s[11] = s[15]; s[15] = s[3]; s[3] = t3;
      for (let i = 0; i < 16; i++) s[i] = InvSbox[s[i]];
      for (let c = 0; c < 4; c++) {
        const k = w[c];
        s[c*4] ^= (k >>> 24) & 0xFF;
        s[c*4+1] ^= (k >>> 16) & 0xFF;
        s[c*4+2] ^= (k >>> 8) & 0xFF;
        s[c*4+3] ^= k & 0xFF;
      }
    }

    const plaintext = new Uint8Array(ciphertext.length);
    let prev0 = ivBytes[0], prev1 = ivBytes[1], prev2 = ivBytes[2], prev3 = ivBytes[3];
    let prev4 = ivBytes[4], prev5 = ivBytes[5], prev6 = ivBytes[6], prev7 = ivBytes[7];
    let prev8 = ivBytes[8], prev9 = ivBytes[9], prev10 = ivBytes[10], prev11 = ivBytes[11];
    let prev12 = ivBytes[12], prev13 = ivBytes[13], prev14 = ivBytes[14], prev15 = ivBytes[15];

    const block = new Uint8Array(16);
    const totalBlocks = ciphertext.length / 16;
    const CHUNK_BLOCKS = 8192; // 每次解密 128KB 异步让出微任务/事件循环
    let blockCount = 0;

    for (let offset = 0; offset < ciphertext.length; offset += 16) {
      for (let i = 0; i < 16; i++) block[i] = ciphertext[offset + i];
      invCipherFast(block);
      plaintext[offset] = block[0] ^ prev0;
      plaintext[offset + 1] = block[1] ^ prev1;
      plaintext[offset + 2] = block[2] ^ prev2;
      plaintext[offset + 3] = block[3] ^ prev3;
      plaintext[offset + 4] = block[4] ^ prev4;
      plaintext[offset + 5] = block[5] ^ prev5;
      plaintext[offset + 6] = block[6] ^ prev6;
      plaintext[offset + 7] = block[7] ^ prev7;
      plaintext[offset + 8] = block[8] ^ prev8;
      plaintext[offset + 9] = block[9] ^ prev9;
      plaintext[offset + 10] = block[10] ^ prev10;
      plaintext[offset + 11] = block[11] ^ prev11;
      plaintext[offset + 12] = block[12] ^ prev12;
      plaintext[offset + 13] = block[13] ^ prev13;
      plaintext[offset + 14] = block[14] ^ prev14;
      plaintext[offset + 15] = block[15] ^ prev15;

      prev0 = ciphertext[offset];
      prev1 = ciphertext[offset + 1];
      prev2 = ciphertext[offset + 2];
      prev3 = ciphertext[offset + 3];
      prev4 = ciphertext[offset + 4];
      prev5 = ciphertext[offset + 5];
      prev6 = ciphertext[offset + 6];
      prev7 = ciphertext[offset + 7];
      prev8 = ciphertext[offset + 8];
      prev9 = ciphertext[offset + 9];
      prev10 = ciphertext[offset + 10];
      prev11 = ciphertext[offset + 11];
      prev12 = ciphertext[offset + 12];
      prev13 = ciphertext[offset + 13];
      prev14 = ciphertext[offset + 14];
      prev15 = ciphertext[offset + 15];

      blockCount++;
      if (blockCount % CHUNK_BLOCKS === 0) {
        if (onProgress) {
          const pct = Math.min(50, Math.round(blockCount / totalBlocks * 50));
          onProgress(pct, '正在解密题库 (' + Math.round(blockCount / totalBlocks * 100) + '%)…');
        }
        await new Promise(r => setTimeout(r, 0)); // 让出 UI 渲染管线，绝不卡死
      }
    }

    if (!plaintext.length) throw new Error('AES 解密失败：密文为空');
    const pad = plaintext[plaintext.length - 1];
    if (pad < 1 || pad > 16 || pad > plaintext.length) {
      throw new Error('AES 解密校验失败（密钥不匹配或题库文件已损坏）');
    }
    for (let pi = 1; pi <= pad; pi++) {
      if (plaintext[plaintext.length - pi] !== pad) {
        throw new Error('AES 解密校验失败（PKCS7 填充异常，密钥不匹配或文件损坏）');
      }
    }
    return plaintext.subarray(0, plaintext.length - pad);
  }

  const SHA256_K = [
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
  ];

  function sha256RawBytes(msgU8) {
    const len = msgU8.length;
    const paddedLen = Math.ceil((len + 9) / 64) * 64;
    const buf = new Uint8Array(paddedLen);
    buf.set(msgU8, 0);
    buf[len] = 0x80;
    const dv = new DataView(buf.buffer);
    dv.setUint32(paddedLen - 8, Math.floor(len / 0x20000000), false);
    dv.setUint32(paddedLen - 4, (len << 3) >>> 0, false);

    const h = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    const w = new Int32Array(64);
    for (let off = 0; off < paddedLen; off += 64) {
      for (let t = 0; t < 16; t++) w[t] = dv.getInt32(off + t * 4, false);
      for (let t = 16; t < 64; t++) {
        const w15 = w[t - 15], w2 = w[t - 2];
        const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
        const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
      }
      let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (let t = 0; t < 64; t++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const temp1 = (hh + S1 + ch + SHA256_K[t] + w[t]) | 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) | 0;
        hh = g; g = f; f = e; e = (d + temp1) | 0;
        d = c; c = b; b = a; a = (temp1 + temp2) | 0;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
      h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
    }
    const out = new Uint8Array(32);
    const outDv = new DataView(out.buffer);
    for (let i = 0; i < 8; i++) outDv.setUint32(i * 4, h[i] >>> 0, false);
    return out;
  }

  function hmacSha256RawBytes(keyU8, msgU8) {
    let k = keyU8;
    if (k.length > 64) k = sha256RawBytes(k);
    const inner = new Uint8Array(64 + msgU8.length);
    const outer = new Uint8Array(64 + 32);
    for (let i = 0; i < 64; i++) {
      const kb = i < k.length ? k[i] : 0;
      inner[i] = kb ^ 0x36;
      outer[i] = kb ^ 0x5c;
    }
    inner.set(msgU8, 64);
    const ih = sha256RawBytes(inner);
    outer.set(ih, 64);
    return sha256RawBytes(outer);
  }

  function bytesToLowerHex(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i++) s += (u8[i] & 0xFF).toString(16).padStart(2, '0');
    return s;
  }

  function constTimeEqualBytes(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= (a[i] ^ b[i]);
    return diff === 0;
  }

  function parseQzbkV4Header(bytes) {
    if (!bytes || bytes.length < 42 || !isQzbk(bytes) || bytes[4] !== 4) {
      throw new Error('无效的 QZBK v4 题库包');
    }
    if (bytes[7] !== 0x5A) throw new Error('QZBK v4 头部校验位异常');
    const tenantLen = bytes[6];
    if (tenantLen < 1 || tenantLen > 64 || bytes.length < 40 + tenantLen) {
      throw new Error('QZBK v4 租户标识长度异常');
    }
    const tenantId = new TextDecoder('utf-8').decode(bytes.subarray(8, 8 + tenantLen));
    const iv = bytes.subarray(8 + tenantLen, 24 + tenantLen);
    const tag = bytes.subarray(24 + tenantLen, 40 + tenantLen);
    const ciphertext = bytes.subarray(40 + tenantLen);
    return { tenantId, tenantLen, iv, tag, ciphertext };
  }

  async function resolveQzbkV4KeyBytes(bytes, opts) {
    const h4 = parseQzbkV4Header(bytes);
    let keyArr = (opts && opts.v4KeyBytes) ? opts.v4KeyBytes : null;
    if (!keyArr && typeof window !== 'undefined' && window.ShellActivation && typeof window.ShellActivation.deriveBankKeyV4 === 'function') {
      keyArr = await Promise.resolve(window.ShellActivation.deriveBankKeyV4(h4.tenantId));
    }
    const keyU8 = keyArr instanceof Uint8Array ? keyArr : (Array.isArray(keyArr) ? new Uint8Array(keyArr) : null);
    if (!keyU8 || keyU8.length !== 16) {
      throw new Error('该题库属于【' + h4.tenantId + '】专属加密包，当前客户端授权不匹配，无法导入');
    }
    return { header: h4, keyU8 };
  }

  async function unpackQzbk(bytes, onProgress, v4KeyBytes) {
    if (bytes.length < 8) throw new Error('无效的题库包（头部过短）');
    const ver = bytes[4];
    if (ver > CURRENT_BANK_VERSION) {
      throw new Error('该题库包采用更高版本的题库格式(v' + ver + ')制作，当前应用版本较低无法解析，请先升级刷题壳后再导入');
    }
    // QZBK v4: 多租户隔离 AES-128-CBC + HMAC-SHA256 KeyCheckTag
    if (ver === 4) {
      const resolved = await resolveQzbkV4KeyBytes(bytes, { v4KeyBytes });
      const h4 = resolved.header;
      const keyU8 = resolved.keyU8;
      if (h4.ciphertext.length === 0 || h4.ciphertext.length % 16 !== 0) {
        throw new Error('QZBK v4 密文块对齐异常');
      }
      const expectedTag = hmacSha256RawBytes(
        keyU8,
        new TextEncoder().encode('QZBK4|' + h4.tenantId + '|' + bytesToLowerHex(h4.iv))
      ).subarray(0, 16);
      if (!constTimeEqualBytes(expectedTag, h4.tag)) {
        throw new Error('该题库属于【' + h4.tenantId + '】专属加密包，当前客户端授权不匹配，无法导入');
      }
      return await aes128CbcDecrypt(h4.ciphertext, keyU8, h4.iv, onProgress);
    }
    // QZBK v3: 工业级 AES-128-CBC 强加密格式（8B 头部 + 16B 随机 IV + AES 密文）
    if (ver === 3) {
      if (bytes.length < 24) throw new Error('QZBK v3 题库数据异常（缺少 IV 向量）');
      const iv = bytes.subarray(8, 24);
      const ciphertext = bytes.subarray(24);
      if (ciphertext.length % 16 !== 0) throw new Error('QZBK v3 密文块对齐异常');
      return await aes128CbcDecrypt(ciphertext, BANK_KEY_V3, iv, onProgress);
    }
    // QZBK v2: 专有掩码流解密
    const payload = bytes.subarray(8);
    const plain = new Uint8Array(payload.length);
    for (let i = 0; i < payload.length; i++) {
      plain[i] = payload[i] ^ BANK_KEY_V2[i % 32] ^ ((i * 7) & 0xFF);
    }
    return plain;
  }

