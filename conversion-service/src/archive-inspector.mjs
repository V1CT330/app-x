import path from "node:path";
import { inflateRawSync } from "node:zlib";

const LIMITS = Object.freeze({
  entries: 10_000,
  entryBytes: 100 * 1024 * 1024,
  totalBytes: 500 * 1024 * 1024,
  compressionRatio: 100,
});

function fail(message) {
  throw Object.assign(new Error(message), { statusCode: 400 });
}

function u16(buffer, offset) {
  if (offset < 0 || offset + 2 > buffer.length) fail("ZIP archive is truncated.");
  return buffer.readUInt16LE(offset);
}
function u32(buffer, offset) {
  if (offset < 0 || offset + 4 > buffer.length) fail("ZIP archive is truncated.");
  return buffer.readUInt32LE(offset);
}
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function readEntry(buffer, entry) {
  if (entry.uncompressed > 2 * 1024 * 1024) return null;
  const compressed = buffer.subarray(entry.dataStart, entry.dataEnd);
  let content;
  try {
    content = entry.method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed, { maxOutputLength: 2 * 1024 * 1024 });
  } catch {
    fail("A project metadata file could not be safely decompressed.");
  }
  if (content.length !== entry.uncompressed || crc32(content) !== entry.crc) fail("A ZIP entry failed its size or checksum validation.");
  return content;
}
function safeName(raw) {
  if (!raw || raw.includes("\\") || raw.includes("\0") || raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) {
    fail("ZIP contains an unsafe file path.");
  }
  const segments = raw.split("/");
  if (segments.some(part => part === ".." || part === ".")) fail("ZIP contains a path traversal entry.");
  const normalized = path.posix.normalize(raw);
  if (normalized === ".." || normalized.startsWith("../") || normalized.startsWith("/")) {
    fail("ZIP contains a path traversal entry.");
  }
  return normalized;
}

/**
 * Inspect ZIP metadata without extracting or executing its contents.
 * ZIP64, encrypted entries, symlinks, unsupported compression, and suspicious
 * paths are rejected deliberately; the build worker can add these safely later.
 */
export function inspectZipBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) fail("Source archive is not a valid ZIP file.");
  const min = Math.max(0, buffer.length - 65_557);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= min; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) fail("ZIP end-of-central-directory record was not found.");

  const disk = u16(buffer, eocd + 4);
  const centralDisk = u16(buffer, eocd + 6);
  const diskEntries = u16(buffer, eocd + 8);
  const totalEntries = u16(buffer, eocd + 10);
  const centralSize = u32(buffer, eocd + 12);
  const centralOffset = u32(buffer, eocd + 16);
  const commentLength = u16(buffer, eocd + 20);
  if (disk || centralDisk || diskEntries !== totalEntries) fail("Multi-disk ZIP archives are not supported.");
  if (totalEntries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) fail("ZIP64 archives are not supported yet.");
  if (totalEntries > LIMITS.entries) fail("ZIP contains too many entries.");
  if (eocd + 22 + commentLength !== buffer.length) fail("ZIP archive has an invalid trailing structure.");
  if (centralOffset + centralSize > eocd) fail("ZIP central directory is out of bounds.");

  let cursor = centralOffset;
  let totalUncompressed = 0;
  const names = new Set();
  const files = [];
  const candidates = [];
  for (let index = 0; index < totalEntries; index++) {
    if (u32(buffer, cursor) !== 0x02014b50) fail("ZIP central directory is malformed.");
    const flags = u16(buffer, cursor + 8);
    const method = u16(buffer, cursor + 10);
    const compressed = u32(buffer, cursor + 20);
    const uncompressed = u32(buffer, cursor + 24);
    const nameLength = u16(buffer, cursor + 28);
    const extraLength = u16(buffer, cursor + 30);
    const entryCommentLength = u16(buffer, cursor + 32);
    const crc = u32(buffer, cursor + 16);\n    const externalAttributes = u32(buffer, cursor + 38);
    const localOffset = u32(buffer, cursor + 42);
    const end = cursor + 46 + nameLength + extraLength + entryCommentLength;
    if (end > centralOffset + centralSize) fail("ZIP central directory entry is truncated.");
    if (flags & 0x0001) fail("Encrypted ZIP entries are not supported.");
    if (![0, 8].includes(method)) fail("ZIP uses an unsupported compression method.");
    if (compressed === 0xffffffff || uncompressed === 0xffffffff || localOffset === 0xffffffff) fail("ZIP64 entries are not supported yet.");
    if (uncompressed > LIMITS.entryBytes) fail("A ZIP entry exceeds the 100 MB uncompressed limit.");
    totalUncompressed += uncompressed;
    if (totalUncompressed > LIMITS.totalBytes) fail("ZIP expands beyond the 500 MB total limit.");
    if (uncompressed > 0 && (compressed === 0 || uncompressed / compressed > LIMITS.compressionRatio)) {
      fail("ZIP compression ratio is suspiciously high.");
    }

    let name;
    try {
      name = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(cursor + 46, cursor + 46 + nameLength));
    } catch {
      fail("ZIP contains a filename that is not valid UTF-8.");
    }
    const normalized = safeName(name);
    const directory = name.endsWith("/");
    if (names.has(normalized)) fail("ZIP contains duplicate file paths.");
    names.add(normalized);

    const unixMode = externalAttributes >>> 16;
    if (((unixMode & 0xf000) === 0xa000)) fail("ZIP symbolic links are not accepted.");
    if (u32(buffer, localOffset) !== 0x04034b50) fail("ZIP local file header is malformed.");
    const localNameLength = u16(buffer, localOffset + 26);
    const localExtraLength = u16(buffer, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressed;
    if (dataStart > centralOffset || dataEnd > centralOffset) fail("ZIP entry data overlaps the central directory.");
    const localName = buffer.subarray(localOffset + 30, localOffset + 30 + localNameLength);
    if (!localName.equals(buffer.subarray(cursor + 46, cursor + 46 + nameLength))) fail("ZIP local and central filenames do not match.");

    if (!directory) {
      files.push({ path: normalized, compressedBytes: compressed, uncompressedBytes: uncompressed, method });
      if (["package.json", "app.json", "app.config.js", "app.config.ts", "index.js", "index.ts", "src/App.tsx"].includes(normalized)) candidates.push(normalized);
    }
    cursor = end;
  }
  if (cursor !== centralOffset + centralSize) fail("ZIP central directory size does not match its entries.");
  if (files.length === 0) fail("ZIP archive contains no files.");
  return {
    valid: true,
    entryCount: totalEntries,
    fileCount: files.length,
    totalUncompressedBytes: totalUncompressed,
    files: files.slice(0, 200),
    candidateProjectFiles: [...new Set(candidates)],
    limits: { maxEntries: LIMITS.entries, maxEntryBytes: LIMITS.entryBytes, maxTotalBytes: LIMITS.totalBytes, maxCompressionRatio: LIMITS.compressionRatio }
  };
}
