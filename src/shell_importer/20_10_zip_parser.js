// [分片→shell_importer.js] ZIP 解析（STORE + DEFLATE，零依赖）｜只改分片；改完 npm run build:parts
  // ================= ZIP 解析（STORE + DEFLATE，零依赖） =================
  const MAX_ZIP_ENTRY_BYTES = 128 * 1024 * 1024;
  const MAX_ZIP_TOTAL_BYTES = 256 * 1024 * 1024;
  const MAX_ZIP_ENTRIES = 50000;

  async function readZip(bufferOrU8, strict=false) {
    const isView = bufferOrU8 instanceof Uint8Array;
    const u8 = isView ? bufferOrU8 : new Uint8Array(bufferOrU8);
    if (u8.length < 22) throw new Error('无效的 ZIP 压缩包（文件过短）');
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    // 定位 End of Central Directory（0x06054b50），严格校验 commentLen 对齐文件尾防尾部伪造签名
    let eocd = -1;
    const scanStart = Math.max(0, u8.length - 66000);
    for (let i = u8.length - 22; i >= scanStart; i--) {
      if (dv.getUint32(i, true) === 0x06054b50 && i + 22 + dv.getUint16(i + 20, true) === u8.length) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error('不是有效的 ZIP 文件（找不到目录结尾）');
    let entryCount = dv.getUint16(eocd + 10, true);
    let cdSize = dv.getUint32(eocd + 12, true);
    let cdOffset = dv.getUint32(eocd + 16, true);
    if (entryCount === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) {
      throw new Error('暂不支持 ZIP64 扩展头压缩包，请使用标准 ZIP 重新打包');
    }
    if (entryCount > MAX_ZIP_ENTRIES) {
      throw new Error('ZIP 条目数超出安全上限（' + MAX_ZIP_ENTRIES + '）');
    }
    if (cdOffset > u8.length || cdOffset + cdSize > eocd) throw new Error('ZIP 中央目录偏移越界，文件可能已损坏');

    const files = new Map();
    let p = cdOffset;
    let totalUncomp = 0;
    for (let n = 0; n < entryCount; n++) {
      if (p + 46 > u8.length) throw new Error('ZIP 中央目录记录截断，文件已损坏');
      if (dv.getUint32(p, true) !== 0x02014b50) break; // central directory header
      const flags = dv.getUint16(p + 8, true);
      if (flags & 0x0001) {
        throw new Error('暂不支持加密 ZIP 压缩包，请去除密码后重新导入');
      }
      const method = dv.getUint16(p + 10, true);
      const crc = dv.getUint32(p + 16, true);
      const compSize = dv.getUint32(p + 20, true);
      const uncompSize = dv.getUint32(p + 24, true);
      const nameLen = dv.getUint16(p + 28, true);
      const extraLen = dv.getUint16(p + 30, true);
      const commentLen = dv.getUint16(p + 32, true);
      const localOff = dv.getUint32(p + 42, true);
      if (compSize === 0xFFFFFFFF || uncompSize === 0xFFFFFFFF || localOff === 0xFFFFFFFF) {
        throw new Error('暂不支持 ZIP64 扩展头压缩包，请使用标准 ZIP 重新打包');
      }
      if (uncompSize > MAX_ZIP_ENTRY_BYTES) {
        throw new Error('ZIP 单文件声明体积超出 128MB 安全上限');
      }
      totalUncomp += uncompSize;
      if (totalUncomp > MAX_ZIP_TOTAL_BYTES) {
        throw new Error('ZIP 解压总大小超出 256MB 安全上限（防解压炸弹拦截）');
      }
      if (p + 46 + nameLen > u8.length) throw new Error('ZIP 文件名偏移越界');
      const name = decodeName(u8, p + 46, nameLen, flags);
      p += 46 + nameLen + extraLen + commentLen;
      if (!name || name.endsWith('/')) continue;
      if (method !== 0 && method !== 8) {
        throw new Error('不支持的 ZIP 压缩算法 (method=' + method + ')，请使用标准 STORE/DEFLATE 压缩');
      }

      // local file header：取真实的 name/extra 长度定位数据起点
      if (localOff + 30 > u8.length) throw new Error('ZIP 本地文件头越界：' + name);
      if (dv.getUint32(localOff, true) !== 0x04034b50) continue;
      const lNameLen = dv.getUint16(localOff + 26, true);
      const lExtraLen = dv.getUint16(localOff + 28, true);
      const dataStart = localOff + 30 + lNameLen + lExtraLen;
      if (dataStart < localOff || dataStart + compSize > u8.length) {
        throw new Error('ZIP 压缩数据体越界（压缩包不完整）：' + name);
      }
      const raw = u8.subarray(dataStart, dataStart + compSize);
      files.set(name.replace(/\\/g, '/'), { method, raw, crc, uncompSize });
    }
    if(strict&&files.size!==entryCount)throw Error('文档目录重复或损坏');
    return files;
  }

  function decodeName(u8, off, len, flags) {
    // bit 11 (0x0800) = UTF-8 文件名；未置位时先按严格 UTF-8 尝试，非法字节序列再回落 GBK
    const slice = u8.subarray(off, off + len);
    if (flags & 0x0800) return new TextDecoder('utf-8').decode(slice);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(slice);
    } catch (_) {
      try { return new TextDecoder('gbk').decode(slice); } catch (e) {
        return new TextDecoder('utf-8').decode(slice);
      }
    }
  }

  async function inflate(raw, uncompSize, crc, cap=MAX_ZIP_ENTRY_BYTES) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('当前 WebView 过旧且无解压能力，请改用 .json 题库或升级系统 WebView');
    }
    // 首选 deflate-raw（Chrome 103+）；老 WebView（如 Chrome 83）只有 deflate/gzip——
    // 好在 zip 目录里就存着未压缩数据的 CRC32 与大小，手工包一层标准 gzip 头尾即可用 gzip 流解压
    let format = 'deflate-raw';
    let payload = raw;
    try {
      new DecompressionStream('deflate-raw');
    } catch (e) {
      format = 'gzip';
      const wrapped = new Uint8Array(raw.length + 18);
      const head = [0x1f, 0x8b, 0x08, 0x00, 0, 0, 0, 0, 0x00, 0xff];
      for (let i = 0; i < 10; i++) wrapped[i] = head[i];
      wrapped.set(raw, 10);
      const dv = new DataView(wrapped.buffer);
      dv.setUint32(10 + raw.length, (crc || 0) >>> 0, true);      // CRC32(未压缩数据)
      dv.setUint32(14 + raw.length, (uncompSize || 0) >>> 0, true); // ISIZE
      payload = wrapped;
    }
    const ds = new DecompressionStream(format);
    const stream = new Blob([payload]).stream().pipeThrough(ds);
    if (stream && typeof stream.getReader === 'function') {
      const reader = stream.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const step = await reader.read();
        if (step.done) break;
        const val = step.value;
        if (!val || !val.byteLength) continue;
        total += val.byteLength;
        if (total > cap) {
          try { await reader.cancel(); } catch (_) {}
          throw new Error('ZIP 单文件解压体积超出 128MB 安全上限（防解压炸弹拦截）');
        }
        chunks.push(val);
      }
      const out = new Uint8Array(total);
      let off = 0;
      for (let i = 0; i < chunks.length; i++) {
        out.set(chunks[i], off);
        off += chunks[i].byteLength;
      }
      return out;
    }
    if(cap<MAX_ZIP_ENTRY_BYTES)throw Error('当前环境无法限量解压');
    const buf = await new Response(stream).arrayBuffer();
    if (buf.byteLength > MAX_ZIP_ENTRY_BYTES) {
      throw new Error('ZIP 单文件解压体积超出 128MB 安全上限（防解压炸弹拦截）');
    }
    return new Uint8Array(buf);
  }

  function crc32(u8) {
    let c, crc = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) {
      c = (crc ^ u8[i]) & 0xFF;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      crc = (crc >>> 8) ^ c;
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

