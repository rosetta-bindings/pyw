// Projects for the pyw page: their storage (IndexedDB) and .zip import/export.
//
// A workspace is { projects: [project], current: id }; a project is
// { id, name, files: { "dir/name.ext": string | Uint8Array }, folders: ["dir"], open, modified }.
// Text files are strings, anything that is not UTF-8 is kept as bytes.

const DB = "pyw", STORE = "kv", KEY = "workspace";
let opened = null;

function openDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** The saved workspace, or null when there is none (or no IndexedDB). */
export async function loadWorkspace() {
  try {
    opened ??= openDb();
    const db = await opened;
    return await new Promise((resolve, reject) => {
      const q = db.transaction(STORE).objectStore(STORE).get(KEY);
      q.onsuccess = () => resolve(q.result ?? null);
      q.onerror = () => reject(q.error);
    });
  } catch {
    return null;
  }
}

export async function saveWorkspace(ws) {
  opened ??= openDb();
  const db = await opened;
  await new Promise((resolve, reject) => {
    const t = db.transaction(STORE, "readwrite");
    t.objectStore(STORE).put(ws, KEY);
    t.oncomplete = resolve;
    t.onerror = t.onabort = () => reject(t.error);
  });
}

// ---- paths: always relative, "/"-separated, no "." or ".." parts ------------------------------

export const dirname = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
export const basename = (p) => p.slice(p.lastIndexOf("/") + 1);
export const join = (dir, name) => (dir ? `${dir}/${name}` : name);

/** A clean relative path, or null for an empty one or one that climbs out with "..". */
export function cleanPath(p) {
  const parts = p.replace(/\\/g, "/").split("/").map((s) => s.trim()).filter((s) => s && s !== ".");
  return parts.length && !parts.includes("..") ? parts.join("/") : null;
}

// ---- contents ---------------------------------------------------------------------------------

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** A string for UTF-8 text, the bytes themselves for anything else. */
export function decodeContent(bytes) {
  try {
    return utf8.decode(bytes);
  } catch {
    return bytes;
  }
}

export const toBytes = (c) => (typeof c === "string" ? new TextEncoder().encode(c) : c);

// ---- zip: written stored (uncompressed), read stored or deflated ------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A .zip Blob of { path: content }. */
export function zip(files) {
  const enc = new TextEncoder(), parts = [], central = [];
  let offset = 0, count = 0;
  for (const [path, content] of Object.entries(files)) {
    const name = enc.encode(path), data = toBytes(content), crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);       // version needed
    local.setUint16(6, 0x0800, true);   // UTF-8 names
    local.setUint16(12, 0x21, true);    // 1980-01-01
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(local, name, data);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint16(8, 0x0800, true);
    entry.setUint16(14, 0x21, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, data.length, true);
    entry.setUint32(24, data.length, true);
    entry.setUint16(28, name.length, true);
    entry.setUint32(42, offset, true);
    central.push(entry, name);
    offset += 30 + name.length + data.length;
    count++;
  }
  const size = central.reduce((n, c) => n + c.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, count, true);
  end.setUint16(10, count, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: "application/zip" });
}

/** { path: bytes } of a .zip; a zip holding a single top folder is read from inside it. */
export async function unzip(buffer) {
  const v = new DataView(buffer), bytes = new Uint8Array(buffer), dec = new TextDecoder();
  let end = buffer.byteLength - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a .zip file");
  const count = v.getUint16(end + 10, true);
  let p = v.getUint32(end + 16, true);
  const out = {};
  for (let i = 0; i < count; i++) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true), extraLen = v.getUint16(p + 30, true);
    const commentLen = v.getUint16(p + 32, true), local = v.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/") || name.startsWith("__MACOSX/") || basename(name) === ".DS_Store") continue;
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + size);
    if (method === 0) out[name] = raw.slice();
    else if (method === 8) {
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      out[name] = new Uint8Array(await new Response(stream).arrayBuffer());
    } else throw new Error(`${name}: unsupported compression method ${method}`);
  }
  const names = Object.keys(out), top = names[0]?.split("/")[0];
  if (names.length && names.every((n) => n.startsWith(`${top}/`))) {
    return Object.fromEntries(names.map((n) => [n.slice(top.length + 1), out[n]]));
  }
  return out;
}
