// Zero-dependency streaming ZIP writer (Store + ZIP64) and random-access reader.
// Designed for large media archives without loading entire files into RAM.
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});
const CHUNK_BYTES = 1024 * 1024;
export const MAX_VIDEO_BYTES = 2 * 1024 ** 3;
export const MAX_ATTACHMENT_BYTES = 50 * 1024 ** 2;
const MAX_ENTRIES = 20000;
const MAX_CD_BYTES = 32 * 1024 * 1024;
const UINT32_MAX = 0xffffffff;
const UINT16_MAX = 0xffff;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Update(crc, bytes) {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

async function crc32Blob(blob) {
  let crc = 0;
  for (let offset = 0; offset < blob.size; offset += CHUNK_BYTES) {
    const chunk = new Uint8Array(await blob.slice(offset, offset + CHUNK_BYTES).arrayBuffer());
    crc = crc32Update(crc, chunk);
  }
  return crc;
}

function validateZipEntryName(name) {
  if (typeof name !== 'string' || !name || name.length > 512) {
    throw new Error('Invalid ZIP entry name.');
  }
  if (name.includes('//') || name.startsWith('/') || /^[a-z]:/i.test(name) || name.includes('\\') || name.includes('\0')) {
    throw new Error('Unsafe ZIP entry path.');
  }
  const parts = name.split('/');
  if (parts.some(part => part === '..' || part === '.')) {
    throw new Error('Unsafe ZIP entry path.');
  }
}

function concatBytes(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function makeZip64Extra(values) {
  const out = new Uint8Array(4 + values.length * 8);
  const view = new DataView(out.buffer);
  view.setUint16(0, 0x0001, true);
  view.setUint16(2, values.length * 8, true);
  values.forEach((value, index) => view.setBigUint64(4 + index * 8, BigInt(value), true));
  return out;
}

function buildLocalHeader(nameBytes, crc, size, threshold = UINT32_MAX) {
  const zip64 = size >= threshold;
  const extra = zip64 ? makeZip64Extra([size, size]) : new Uint8Array(0);
  const header = new Uint8Array(30);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, zip64 ? 45 : 20, true);
  view.setUint16(6, 0x0800, true); // UTF-8 filename
  view.setUint16(8, 0, true); // Store
  view.setUint32(14, crc, true);
  view.setUint32(18, zip64 ? UINT32_MAX : size, true);
  view.setUint32(22, zip64 ? UINT32_MAX : size, true);
  view.setUint16(26, nameBytes.length, true);
  view.setUint16(28, extra.length, true);
  return concatBytes([header, nameBytes, extra]);
}

function buildCentralHeader(entry, threshold = UINT32_MAX) {
  const needsSize = entry.size >= threshold;
  const needsOffset = entry.offset >= threshold;
  const extraValues = [];
  if (needsSize) extraValues.push(entry.size, entry.size);
  if (needsOffset) extraValues.push(entry.offset);
  const extra = extraValues.length ? makeZip64Extra(extraValues) : new Uint8Array(0);
  const header = new Uint8Array(46);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, extraValues.length ? 45 : 20, true);
  view.setUint16(6, extraValues.length ? 45 : 20, true);
  view.setUint16(8, 0x0800, true);
  view.setUint16(10, 0, true);
  view.setUint32(16, entry.crc, true);
  view.setUint32(20, needsSize ? UINT32_MAX : entry.size, true);
  view.setUint32(24, needsSize ? UINT32_MAX : entry.size, true);
  view.setUint16(28, entry.nameBytes.length, true);
  view.setUint16(30, extra.length, true);
  view.setUint32(42, needsOffset ? UINT32_MAX : entry.offset, true);
  return concatBytes([header, entry.nameBytes, extra]);
}

function buildEndRecords(count, cdSize, cdOffset, threshold = UINT32_MAX) {
  const parts = [];
  const needsZip64 = count >= UINT16_MAX || cdSize >= threshold || cdOffset >= threshold;
  if (needsZip64) {
    const z64 = new Uint8Array(56);
    const zv = new DataView(z64.buffer);
    zv.setUint32(0, 0x06064b50, true);
    zv.setBigUint64(4, 44n, true);
    zv.setUint16(12, 45, true);
    zv.setUint16(14, 45, true);
    zv.setBigUint64(24, BigInt(count), true);
    zv.setBigUint64(32, BigInt(count), true);
    zv.setBigUint64(40, BigInt(cdSize), true);
    zv.setBigUint64(48, BigInt(cdOffset), true);
    const locator = new Uint8Array(20);
    const lv = new DataView(locator.buffer);
    lv.setUint32(0, 0x07064b50, true);
    lv.setBigUint64(8, BigInt(cdOffset + cdSize), true);
    lv.setUint32(16, 1, true);
    parts.push(z64, locator);
  }
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, Math.min(count, UINT16_MAX), true);
  ev.setUint16(10, Math.min(count, UINT16_MAX), true);
  ev.setUint32(12, needsZip64 ? UINT32_MAX : cdSize, true);
  ev.setUint32(16, needsZip64 ? UINT32_MAX : cdOffset, true);
  parts.push(eocd);
  return concatBytes(parts);
}

export function createZipWriter(sink, {zip64Threshold = UINT32_MAX} = {}) {
  const entries = [];
  let offset = 0;
  let done = false;

  async function writeBlobChunks(blob) {
    for (let pos = 0; pos < blob.size; pos += CHUNK_BYTES) {
      await sink.write(blob.slice(pos, pos + CHUNK_BYTES));
    }
  }

  return {
    async addEntry(name, data) {
      if (done) throw new Error('ZIP writer is already closed.');
      validateZipEntryName(name);
      const nameBytes = encoder.encode(name);
      let bytes = null;
      let blob = null;
      let size;
      let crc;
      if (data instanceof Blob) {
        blob = data;
        size = blob.size;
        crc = await crc32Blob(blob);
      } else {
        bytes = typeof data === 'string' ? encoder.encode(data) : new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength ?? data.length);
        size = bytes.length;
        crc = crc32Update(0, bytes);
      }
      const header = buildLocalHeader(nameBytes, crc, size, zip64Threshold);
      const entryOffset = offset;
      await sink.write(header);
      if (blob) await writeBlobChunks(blob);
      else if (bytes.length) await sink.write(bytes);
      offset += header.length + size;
      entries.push({nameBytes, crc, size, offset: entryOffset});
    },
    async finish() {
      if (done) return;
      done = true;
      const cdOffset = offset;
      let cdSize = 0;
      for (const entry of entries) {
        const header = buildCentralHeader(entry, zip64Threshold);
        await sink.write(header);
        cdSize += header.length;
      }
      await sink.write(buildEndRecords(entries.length, cdSize, cdOffset, zip64Threshold));
      await sink.close();
    },
    async abort() {
      if (done) return;
      done = true;
      await sink.abort?.();
    }
  };
}

export async function createZipDownloadSink(filename) {
  if (typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function') {
    const handle = await window.showSaveFilePicker({
      suggestedName: filename,
      types: [{description: 'ZIP archive', accept: {'application/zip': ['.zip']}}]
    });
    return handle.createWritable();
  }
  const chunks = [];
  return {
    async write(data) {
      chunks.push(data instanceof Blob ? data : new Blob([data]));
    },
    async close() {
      const blob = new Blob(chunks, {type: 'application/zip'});
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.style.display = 'none';
        document.body.append(link);
        link.click();
        link.remove();
      } finally {
        const timer = setTimeout(() => URL.revokeObjectURL(url), 60000);
        if (typeof timer === 'object' && typeof timer?.unref === 'function') timer.unref();
      }
    },
    async abort() {
      chunks.length = 0;
    }
  };
}

function findEocdOffset(tail) {
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  for (let i = tail.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) !== 0x06054b50) continue;
    const commentLength = view.getUint16(i + 20, true);
    if (i + 22 + commentLength === tail.length) return i;
  }
  throw new Error('Invalid ZIP archive: missing end of central directory.');
}

async function readZip64DirectoryRange(file, locatorStart) {
  if (locatorStart < 0) throw new Error('Invalid ZIP64 archive.');
  const loc = new DataView(await file.slice(locatorStart, locatorStart + 20).arrayBuffer());
  if (loc.getUint32(0, true) !== 0x07064b50 || loc.getUint32(4, true) || loc.getUint32(16, true) !== 1) throw new Error('Invalid ZIP64 locator.');
  const z64Offset = Number(loc.getBigUint64(8, true));
  if (!Number.isSafeInteger(z64Offset) || z64Offset + 56 > locatorStart) throw new Error('Invalid ZIP64 header.');
  const z64 = new DataView(await file.slice(z64Offset, z64Offset + 56).arrayBuffer());
  if (z64.getUint32(0, true) !== 0x06064b50) throw new Error('Invalid ZIP64 header.');
  const recordSize = Number(z64.getBigUint64(4, true));
  if (recordSize < 44 || z64Offset + 12 + recordSize !== locatorStart ||
      z64.getBigUint64(16, true) || z64.getBigUint64(24, true) !== z64.getBigUint64(32, true)) {
    throw new Error('Invalid ZIP64 directory record.');
  }
  return {
    directoryEnd: z64Offset,
    count: Number(z64.getBigUint64(32, true)),
    cdSize: Number(z64.getBigUint64(40, true)),
    cdOffset: Number(z64.getBigUint64(48, true))
  };
}

async function resolveCentralDirectoryRange(file, tail, tailStart, eocdPos) {
  const view = new DataView(tail.buffer, tail.byteOffset + eocdPos, 22);
  let directoryEnd = tailStart + eocdPos;
  if (view.getUint32(4, true) || view.getUint16(8, true) !== view.getUint16(10, true)) {
    throw new Error('Invalid or multi-disk ZIP archive.');
  }
  let count = view.getUint16(10, true);
  let cdSize = view.getUint32(12, true);
  let cdOffset = view.getUint32(16, true);
  if (count === UINT16_MAX || cdSize === UINT32_MAX || cdOffset === UINT32_MAX) {
    ({directoryEnd, count, cdSize, cdOffset} = await readZip64DirectoryRange(file, tailStart + eocdPos - 20));
  }
  if (count > MAX_ENTRIES || cdSize > MAX_CD_BYTES || !Number.isSafeInteger(cdOffset) || cdOffset + cdSize !== directoryEnd) {
    throw new Error('Invalid or oversized ZIP central directory.');
  }
  return {count, cdSize, cdOffset};
}

function parseZip64Extra(extra, sizes) {
  const fields = ['uncompressed', 'compressed', 'localOffset'].filter(key => sizes[key] === UINT32_MAX);
  if (!fields.length) return;
  const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  let pos = 0;
  while (pos + 4 <= extra.length) {
    const id = view.getUint16(pos, true);
    const len = view.getUint16(pos + 2, true);
    pos += 4;
    if (pos + len > extra.length) break;
    if (id === 1) {
      if (len < fields.length * 8) break;
      for (const key of fields) {
        sizes[key] = Number(view.getBigUint64(pos, true));
        if (!Number.isSafeInteger(sizes[key])) throw new Error('Invalid ZIP64 entry size or offset.');
        pos += 8;
      }
      return;
    }
    pos += len;
  }
  throw new Error('Missing or truncated ZIP64 entry data.');
}

function parseCentralDirectory(cdBytes, count, cdOffset) {
  const entries = new Map();
  const view = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);
  let pos = 0;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > cdBytes.length || view.getUint32(pos, true) !== 0x02014b50) {
      throw new Error('Corrupt ZIP central directory.');
    }
    const method = view.getUint16(pos + 10, true);
    const crc = view.getUint32(pos + 16, true);
    const sizes = {
      compressed: view.getUint32(pos + 20, true),
      uncompressed: view.getUint32(pos + 24, true),
      localOffset: view.getUint32(pos + 42, true)
    };
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const nameStart = pos + 46;
    const extraStart = nameStart + nameLen;
    const nextPos = extraStart + extraLen + commentLen;
    if (nextPos > cdBytes.length) throw new Error('Truncated ZIP central directory.');
    const name = decoder.decode(cdBytes.subarray(nameStart, extraStart));
    validateZipEntryName(name);
    if (entries.has(name)) throw new Error('Duplicate ZIP entry: ' + name);
    parseZip64Extra(cdBytes.subarray(extraStart, extraStart + extraLen), sizes);
    if (sizes.localOffset + 30 + sizes.compressed > cdOffset || view.getUint16(pos + 34, true)) {
      throw new Error('Invalid ZIP entry bounds or disk.');
    }
    entries.set(name, {name, flags: view.getUint16(pos + 8, true), method, crc, ...sizes});
    pos = nextPos;
  }
  if (pos !== cdBytes.length) throw new Error('Invalid ZIP central directory count.');
  const ordered = [...entries.values()].sort((a, b) => a.localOffset - b.localOffset);
  for (const [i, entry] of ordered.entries()) {
    entry.end = ordered[i + 1]?.localOffset ?? cdOffset;
    if (entry.localOffset + 30 + entry.compressed > entry.end) throw new Error('Overlapping ZIP entries.');
  }
  return entries;
}

async function inflateBounded(blob, maxBytes) {
  const stream = blob.stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  let crc = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('ZIP entry exceeds maximum allowed size.');
      }
      crc = crc32Update(crc, value);
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return {chunks, total, crc};
}

export async function openZipArchive(file) {
  if (!(file instanceof Blob) || file.size < 22) {
    throw new Error('Choose a valid .zip library file.');
  }
  const tailLen = Math.min(file.size, 65557);
  const tailStart = file.size - tailLen;
  const tail = new Uint8Array(await file.slice(tailStart, file.size).arrayBuffer());
  const eocdPos = findEocdOffset(tail);
  const {count, cdSize, cdOffset} = await resolveCentralDirectoryRange(file, tail, tailStart, eocdPos);
  const cdBytes = new Uint8Array(await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
  const entries = parseCentralDirectory(cdBytes, count, cdOffset);

  async function checkHeader(name) {
    const entry = entries.get(name);
    if (!entry) throw new Error('Missing ZIP entry: ' + name);
    if (entry.method !== 0 && entry.method !== 8) throw new Error('Unsupported ZIP compression method.');
    if (entry.flags & 1) throw new Error('Encrypted ZIP entries are unsupported.');
    if (entry.method === 0 && entry.compressed !== entry.uncompressed) throw new Error('Corrupt stored ZIP entry.');
    const start = entry.localOffset + 30;
    const local = new DataView(await file.slice(entry.localOffset, start).arrayBuffer());
    if (local.getUint32(0, true) !== 0x04034b50 || local.getUint16(6, true) !== entry.flags ||
        local.getUint16(8, true) !== entry.method) throw new Error('Corrupt ZIP local header.');
    const nameLen = local.getUint16(26, true);
    const dataOffset = start + nameLen + local.getUint16(28, true);
    if (dataOffset + entry.compressed > entry.end) throw new Error('Truncated ZIP entry data.');
    const fields = new Uint8Array(await file.slice(start, dataOffset).arrayBuffer());
    if (decoder.decode(fields.subarray(0, nameLen)) !== name) throw new Error('Corrupt ZIP local header filename.');
    // With a data descriptor, the final CRC and sizes follow the payload.
    if (!(entry.flags & 8)) {
      const sizes = {compressed: local.getUint32(18, true), uncompressed: local.getUint32(22, true)};
      parseZip64Extra(fields.subarray(nameLen), sizes);
      if (sizes.compressed !== entry.compressed || sizes.uncompressed !== entry.uncompressed) {
        throw new Error('Corrupt ZIP local header sizes.');
      }
      if (local.getUint32(14, true) !== entry.crc) throw new Error('Corrupt ZIP local header (CRC mismatch).');
    }
    return dataOffset;
  }

  async function readEntryBlob(name, {maxBytes = MAX_VIDEO_BYTES, type = 'application/octet-stream'} = {}) {
    const entry = entries.get(name);
    if (entry && entry.uncompressed > maxBytes) throw new Error('ZIP entry exceeds maximum allowed size.');
    const dataOffset = await checkHeader(name);
    const rawSlice = file.slice(dataOffset, dataOffset + entry.compressed, type);
    if (entry.method === 0) {
      const actualCrc = await crc32Blob(rawSlice);
      if (actualCrc !== entry.crc) throw new Error('Corrupt ZIP entry (CRC mismatch): ' + name);
      return rawSlice;
    }
    const {chunks, total, crc} = await inflateBounded(rawSlice, entry.uncompressed);
    if (total !== entry.uncompressed || crc !== entry.crc) {
      throw new Error('Corrupt ZIP entry (CRC mismatch): ' + name);
    }
    return new Blob(chunks, {type});
  }

  return {
    entries,
    has: name => entries.has(name),
    getMeta: name => entries.get(name) || null,
    checkHeader,
    readBlob: readEntryBlob,
    async readText(name, {maxBytes = 10 * 1024 * 1024} = {}) {
      const blob = await readEntryBlob(name, {maxBytes, type: 'text/plain; charset=utf-8'});
      return decoder.decode(new Uint8Array(await blob.arrayBuffer()));
    }
  };
}
