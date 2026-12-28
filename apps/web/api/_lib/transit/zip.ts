// Minimal ZIP reader (stored and deflated entries) on Node's zlib, so the importer needs
// no dependency. Entries are untrusted data: sizes are capped, names are only keys.
import { inflateRawSync } from "node:zlib";

/** Largest entry accepted once inflated (the biggest real file is ~60 MB). */
const MAX_ENTRY = 200 * 1024 * 1024;

/** End of central directory: signature 0x06054b50 within the last 64 KB + 22 bytes. */
function endOfDirectory(buf: Buffer): number {
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  throw new Error("zip_invalid");
}

/** Whether a record of `size` fixed bytes with `signature` starts at `at`. */
function expectRecord(buf: Buffer, at: number, size: number, signature: number): void {
  if (at + size > buf.length || buf.readUInt32LE(at) !== signature) throw new Error("zip_invalid");
}

interface Entry {
  name: string;
  method: number;
  csize: number;
  usize: number;
  local: number;
  /** Where the next central directory record starts. */
  next: number;
}

function centralEntry(buf: Buffer, p: number): Entry {
  expectRecord(buf, p, 46, 0x02014b50);
  const nameLen = buf.readUInt16LE(p + 28);
  return {
    name: buf.toString("utf8", p + 46, p + 46 + nameLen),
    method: buf.readUInt16LE(p + 10),
    csize: buf.readUInt32LE(p + 20),
    usize: buf.readUInt32LE(p + 24),
    local: buf.readUInt32LE(p + 42),
    next: p + 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32),
  };
}

function entryData(buf: Buffer, { method, csize, usize, local }: Entry): Buffer {
  if (usize > MAX_ENTRY) throw new Error("zip_entry_too_big");
  expectRecord(buf, local, 30, 0x04034b50);
  const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  const raw = buf.subarray(start, start + csize);
  if (method === 0) return raw;
  if (method === 8) return inflateRawSync(raw, { maxOutputLength: MAX_ENTRY });
  throw new Error("zip_method_unsupported");
}

export function unzip(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const eocd = endOfDirectory(buf);
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    const entry = centralEntry(buf, p);
    p = entry.next;
    if (!entry.name.endsWith("/")) out.set(entry.name, entryData(buf, entry));
  }
  return out;
}
