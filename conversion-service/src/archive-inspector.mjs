import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";

const LIMITS = Object.freeze({
  entries: 10_000,
  entryBytes: 100 * 1024 * 1024,
  totalBytes: 500 * 1024 * 1024,
  compressionRatio: 100,
  metadataBytes: 2 * 1024 * 1024,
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
function safeName(raw) {
  if (!raw || raw.includes("\\") || raw.includes("\0") || raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) {
    fail("ZIP contains an unsafe file path.");
  }
  if (raw.split("/").some(part => part === ".." || part === ".")) fail("ZIP contains a path traversal entry.");
  const normalized = path.posix.normalize(raw);
  if (normalized === ".." || normalized.startsWith("../") || normalized.startsWith("/")) fail("ZIP contains a path traversal entry.");
  return normalized;
}
function readEntry(buffer, entry) {
  if (entry.uncompressed > LIMITS.metadataBytes) return null;
  const compressed = buffer.subarray(entry.dataStart, entry.dataEnd);
  let content;
  try {
    content = entry.method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed, { maxOutputLength: LIMITS.metadataBytes });
  } catch {
    fail("A project metadata file could not be safely decompressed.");
  }
  if (content.length !== entry.uncompressed || crc32(content) !== entry.crc) fail("A ZIP entry failed its size or checksum validation.");
  return content;
}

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
  const inspectable = [];

  for (let index = 0; index < totalEntries; index++) {
    if (u32(buffer, cursor) !== 0x02014b50) fail("ZIP central directory is malformed.");
    const flags = u16(buffer, cursor + 8);
    const method = u16(buffer, cursor + 10);
    const crc = u32(buffer, cursor + 16);
    const compressed = u32(buffer, cursor + 20);
    const uncompressed = u32(buffer, cursor + 24);
    const nameLength = u16(buffer, cursor + 28);
    const extraLength = u16(buffer, cursor + 30);
    const entryCommentLength = u16(buffer, cursor + 32);
    const externalAttributes = u32(buffer, cursor + 38);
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
    if ((unixMode & 0xf000) === 0xa000) fail("ZIP symbolic links are not accepted.");

    if (u32(buffer, localOffset) !== 0x04034b50) fail("ZIP local file header is malformed.");
    const localFlags = u16(buffer, localOffset + 6);
    const localMethod = u16(buffer, localOffset + 8);
    const localNameLength = u16(buffer, localOffset + 26);
    const localExtraLength = u16(buffer, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressed;
    if (localFlags !== flags || localMethod !== method) fail("ZIP local and central headers do not match.");
    if (dataStart > centralOffset || dataEnd > centralOffset) fail("ZIP entry data overlaps the central directory.");
    const localName = buffer.subarray(localOffset + 30, localOffset + 30 + localNameLength);
    if (!localName.equals(buffer.subarray(cursor + 46, cursor + 46 + nameLength))) fail("ZIP local and central filenames do not match.");

    if (!directory) {
      files.push({ path: normalized, compressedBytes: compressed, uncompressedBytes: uncompressed, method });
      const baseName = path.posix.basename(normalized);
      if (["package.json", "app.json", "app.config.js", "app.config.ts", "index.js", "index.ts", "App.tsx", "App.jsx", "App.js"].includes(baseName)) {
        candidates.push(normalized);
        inspectable.push({ path: normalized, dataStart, dataEnd, uncompressed, method, crc });
      }
    }
    cursor = end;
  }

  if (cursor !== centralOffset + centralSize) fail("ZIP central directory size does not match its entries.");
  if (files.length === 0) fail("ZIP archive contains no files.");

  const packageEntry = inspectable.find(entry => path.posix.basename(entry.path) === "package.json");
  const appJsonEntry = inspectable.find(entry => path.posix.basename(entry.path) === "app.json");
  let packageJson = null;
  let appJson = null;
  if (packageEntry) {
    try { packageJson = JSON.parse(readEntry(buffer, packageEntry)?.toString("utf8") || "null"); }
    catch { fail("package.json is not valid JSON."); }
  }
  if (appJsonEntry) {
    try { appJson = JSON.parse(readEntry(buffer, appJsonEntry)?.toString("utf8") || "null"); }
    catch { fail("app.json is not valid JSON."); }
  }

  const dependencies = { ...(packageJson?.dependencies || {}), ...(packageJson?.devDependencies || {}) };
  const dependencyNames = Object.keys(dependencies).filter(name =>
    name === "expo" || name === "react-native" || name === "react" || name.startsWith("@react-navigation/") ||
    name === "next" || name === "vite" || name.startsWith("@capacitor/") || name.startsWith("@ionic/")
  ).sort();
  let framework = "unknown";
  if (dependencies.expo) framework = "Expo / React Native";
  else if (dependencies["react-native"]) framework = "React Native";
  else if (dependencies["@capacitor/core"] || dependencies["@ionic/react"]) framework = "Web app / Capacitor or Ionic";
  else if (dependencies.next || dependencies.vite) framework = "Web app source";
  const appConfig = appJson?.expo || appJson || null;

  return {
    valid: true,
    entryCount: totalEntries,
    fileCount: files.length,
    totalUncompressedBytes: totalUncompressed,
    files: files.slice(0, 200),
    candidateProjectFiles: [...new Set(candidates)],
    projectProfile: {
      framework,
      packageName: typeof packageJson?.name === "string" ? packageJson.name : null,
      appName: typeof appConfig?.name === "string" ? appConfig.name : null,
      entrypoint: typeof packageJson?.main === "string" ? packageJson.main : null,
      dependencies: dependencyNames,
      expoConfigFound: Boolean(appConfig && (appConfig.slug || appConfig.name || appConfig.android))
    },
    limits: { maxEntries: LIMITS.entries, maxEntryBytes: LIMITS.entryBytes, maxTotalBytes: LIMITS.totalBytes, maxCompressionRatio: LIMITS.compressionRatio }
  };
}

export async function extractInspectedZip(buffer,destination){
  const profile=inspectZipBuffer(buffer);
  await mkdir(destination,{recursive:true});
  const min=Math.max(0,buffer.length-65_557);let eocd=-1;
  for(let i=buffer.length-22;i>=min;i--)if(buffer.readUInt32LE(i)===0x06054b50){eocd=i;break;}
  const total=u16(buffer,eocd+10);let cursor=u32(buffer,eocd+16);let totalWritten=0;const extracted=[];
  for(let i=0;i<total;i++){
    const flags=u16(buffer,cursor+8),method=u16(buffer,cursor+10),crc=u32(buffer,cursor+16);
    const compressed=u32(buffer,cursor+20),uncompressed=u32(buffer,cursor+24),nameLength=u16(buffer,cursor+28);
    const extraLength=u16(buffer,cursor+30),commentLength=u16(buffer,cursor+32),localOffset=u32(buffer,cursor+42);
    const raw=new TextDecoder("utf-8",{fatal:true}).decode(buffer.subarray(cursor+46,cursor+46+nameLength));
    const relative=safeName(raw);const directory=raw.endsWith("/");
    const localNameLength=u16(buffer,localOffset+26),localExtraLength=u16(buffer,localOffset+28);
    const start=localOffset+30+localNameLength+localExtraLength,end=start+compressed;
    if(flags&0x0001||![0,8].includes(method)||end>buffer.length)fail("ZIP entry cannot be safely extracted.");
    if(directory){await mkdir(path.join(destination,relative),{recursive:true});}
    else{
      const packed=buffer.subarray(start,end);
      let content;
      try{content=method===0?Buffer.from(packed):inflateRawSync(packed,{maxOutputLength:LIMITS.entryBytes});}
      catch{fail("ZIP entry failed bounded decompression.");}
      if(content.length!==uncompressed||crc32(content)!==crc)fail("ZIP entry failed size or checksum validation.");
      totalWritten+=content.length;if(totalWritten>LIMITS.totalBytes)fail("ZIP expanded beyond the total extraction limit.");
      const target=path.resolve(destination,relative);
      if(target!==destination&&!target.startsWith(path.resolve(destination)+path.sep))fail("ZIP extraction path escaped its workspace.");
      await mkdir(path.dirname(target),{recursive:true});
      await writeFile(target,content,{flag:"wx",mode:0o600});
      extracted.push({path:relative,sizeBytes:content.length});
    }
    cursor+=46+nameLength+extraLength+commentLength;
  }
  return {files:extracted,totalBytes:totalWritten,profile};
}
