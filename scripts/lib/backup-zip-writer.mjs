// Resumable ZIP writer for stepped backups.
//
// Entries are appended one at a time (stored entries may be appended in
// slices). The full writer state is plain JSON so it can be persisted in a
// job checkpoint after every step; on resume the partial file is truncated
// back to the checkpointed offset, which makes replaying a step idempotent.
//
// Stored entries use a data descriptor (flag bit 3) because CRC and sizes
// are only final when the entry is complete. Deflated entries are written
// in one call (SQL parts and JSON manifests are size-bounded by the caller).

import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { deflateRawSync, inflateRawSync } from "node:zlib";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[i] = value >>> 0;
  }
  return table;
})();

export function crc32Update(crc, buffer) {
  let value = (crc ^ 0xffffffff) >>> 0;
  for (const byte of buffer) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date(1980, 0, 1);
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  const dosDate = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  return { dosDate, dosTime };
}

const ZIP64_LIMIT = 0xffffffff;

function localHeader({ nameBytes, method, crc, compressedSize, uncompressedSize, dosDate, dosTime, descriptor }) {
  const zip64 = compressedSize >= ZIP64_LIMIT || uncompressedSize >= ZIP64_LIMIT;
  const extra = zip64 ? Buffer.alloc(20) : Buffer.alloc(0);
  if (zip64) {
    extra.writeUInt16LE(0x0001, 0);
    extra.writeUInt16LE(16, 2);
    extra.writeBigUInt64LE(BigInt(uncompressedSize), 4);
    extra.writeBigUInt64LE(BigInt(compressedSize), 12);
  }
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(zip64 ? 45 : 20, 4);
  header.writeUInt16LE(0x0800 | (descriptor ? 0x0008 : 0), 6); // UTF-8 names (+ data descriptor)
  header.writeUInt16LE(method, 8);
  header.writeUInt16LE(dosTime, 10);
  header.writeUInt16LE(dosDate, 12);
  header.writeUInt32LE(descriptor ? 0 : crc, 14);
  header.writeUInt32LE(descriptor || zip64 ? ZIP64_LIMIT : compressedSize, 18);
  header.writeUInt32LE(descriptor || zip64 ? ZIP64_LIMIT : uncompressedSize, 22);
  header.writeUInt16LE(nameBytes.length, 26);
  header.writeUInt16LE(extra.length, 28);
  return Buffer.concat([header, nameBytes, extra]);
}

function dataDescriptor({ crc, compressedSize, uncompressedSize }) {
  const zip64 = compressedSize >= ZIP64_LIMIT || uncompressedSize >= ZIP64_LIMIT;
  const buffer = Buffer.alloc(zip64 ? 24 : 16);
  buffer.writeUInt32LE(0x08074b50, 0);
  buffer.writeUInt32LE(crc, 4);
  if (zip64) {
    buffer.writeBigUInt64LE(BigInt(compressedSize), 8);
    buffer.writeBigUInt64LE(BigInt(uncompressedSize), 16);
  } else {
    buffer.writeUInt32LE(compressedSize, 8);
    buffer.writeUInt32LE(uncompressedSize, 12);
  }
  return buffer;
}


// Truncate an append-only checkpoint file back to its recorded length,
// creating it when absent. Never append mode ("a+"): Windows refuses
// ftruncate on append handles with EPERM, and append handles ignore
// positional writes. The handle is closed on every path.
export async function truncateToCheckpoint(path, bytes) {
  let handle;
  try {
    handle = await open(path, "r+");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    handle = await open(path, "w+");
  }
  try {
    const info = await handle.stat();
    if (info.size < bytes) {
      throw new Error(`Backup workspace file ${path} is shorter than its checkpoint`);
    }
    if (info.size > bytes) await handle.truncate(bytes);
  } finally {
    await handle.close().catch(() => {});
  }
}

export function emptyZipState() {
  return { offset: 0, entries: [], current: null };
}

export class ResumableZipWriter {
  constructor(handle, state) {
    this.handle = handle;
    this.state = state;
  }

  // Open (creating if needed) and truncate to the checkpointed offset so a
  // partially written step is replayed from a known-good position.
  static async open(path, state = emptyZipState()) {
    // Never append mode ("a+"): on Windows an append handle cannot be
    // truncated (EPERM on ftruncate) and ignores positional writes.
    // "r+" keeps the existing partial file; "w+" creates it when absent.
    let handle;
    try {
      handle = await open(path, "r+");
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      handle = await open(path, "w+");
    }
    try {
      const info = await handle.stat();
      if (info.size < state.offset) {
        throw new Error("Partial archive is shorter than its checkpoint; the backup cannot be resumed safely");
      }
      if (info.size > state.offset) await handle.truncate(state.offset);
    } catch (error) {
      await handle.close().catch(() => {});
      throw error;
    }
    return new ResumableZipWriter(handle, state);
  }

  async writeAtOffset(buffer) {
    let written = 0;
    while (written < buffer.length) {
      const { bytesWritten } = await this.handle.write(buffer, written, buffer.length - written, this.state.offset + written);
      if (!bytesWritten) throw new Error("Could not write to the partial archive");
      written += bytesWritten;
    }
    this.state.offset += buffer.length;
  }

  async beginStoredEntry(name, uncompressedSize, mtime = new Date()) {
    if (this.state.current) throw new Error(`ZIP entry ${this.state.current.name} is still open`);
    const nameBytes = Buffer.from(name, "utf8");
    const { dosDate, dosTime } = dosDateTime(mtime);
    const localHeaderOffset = this.state.offset;
    await this.writeAtOffset(localHeader({
      nameBytes, method: 0, crc: 0,
      compressedSize: uncompressedSize, uncompressedSize,
      dosDate, dosTime, descriptor: true,
    }));
    this.state.current = {
      name, method: 0, crc: 0, written: 0, uncompressedSize,
      localHeaderOffset, dosDate, dosTime,
    };
    return this.state.current;
  }

  async appendStoredSlice(buffer) {
    const current = this.state.current;
    if (!current) throw new Error("No stored ZIP entry is open");
    if (current.written + buffer.length > current.uncompressedSize) {
      throw new Error(`ZIP entry ${current.name} received more data than declared`);
    }
    await this.writeAtOffset(buffer);
    current.crc = crc32Update(current.crc, buffer);
    current.written += buffer.length;
  }

  async finishStoredEntry(sha256 = null) {
    const current = this.state.current;
    if (!current) throw new Error("No stored ZIP entry is open");
    if (current.written !== current.uncompressedSize) {
      throw new Error(`ZIP entry ${current.name} is incomplete: ${current.written}/${current.uncompressedSize} bytes`);
    }
    await this.writeAtOffset(dataDescriptor({
      crc: current.crc,
      compressedSize: current.uncompressedSize,
      uncompressedSize: current.uncompressedSize,
    }));
    const entry = {
      name: current.name, method: 0, crc: current.crc,
      compressedSize: current.uncompressedSize,
      uncompressedSize: current.uncompressedSize,
      localHeaderOffset: current.localHeaderOffset,
      dosDate: current.dosDate, dosTime: current.dosTime,
      sha256,
    };
    this.state.entries.push(entry);
    this.state.current = null;
    return entry;
  }

  async addDeflatedEntry(name, buffer, mtime = new Date()) {
    if (this.state.current) throw new Error(`ZIP entry ${this.state.current.name} is still open`);
    const compressed = deflateRawSync(buffer, { level: 6 });
    const crc = crc32Update(0, buffer);
    const nameBytes = Buffer.from(name, "utf8");
    const { dosDate, dosTime } = dosDateTime(mtime);
    const localHeaderOffset = this.state.offset;
    await this.writeAtOffset(localHeader({
      nameBytes, method: 8, crc,
      compressedSize: compressed.length, uncompressedSize: buffer.length,
      dosDate, dosTime, descriptor: false,
    }));
    await this.writeAtOffset(compressed);
    const entry = {
      name, method: 8, crc,
      compressedSize: compressed.length, uncompressedSize: buffer.length,
      localHeaderOffset, dosDate, dosTime,
      sha256: createHash("sha256").update(buffer).digest("hex"),
    };
    this.state.entries.push(entry);
    return entry;
  }

  async finalize() {
    if (this.state.current) throw new Error(`ZIP entry ${this.state.current.name} is still open`);
    const centralStart = this.state.offset;
    for (const entry of this.state.entries) {
      const nameBytes = Buffer.from(entry.name, "utf8");
      const zip64 = entry.compressedSize >= ZIP64_LIMIT
        || entry.uncompressedSize >= ZIP64_LIMIT
        || entry.localHeaderOffset >= ZIP64_LIMIT;
      const extra = zip64 ? Buffer.alloc(28) : Buffer.alloc(0);
      if (zip64) {
        extra.writeUInt16LE(0x0001, 0);
        extra.writeUInt16LE(24, 2);
        extra.writeBigUInt64LE(BigInt(entry.uncompressedSize), 4);
        extra.writeBigUInt64LE(BigInt(entry.compressedSize), 12);
        extra.writeBigUInt64LE(BigInt(entry.localHeaderOffset), 20);
      }
      const header = Buffer.alloc(46);
      header.writeUInt32LE(0x02014b50, 0);
      header.writeUInt16LE(45, 4); // version made by
      header.writeUInt16LE(zip64 ? 45 : 20, 6);
      header.writeUInt16LE(0x0800 | (entry.method === 0 ? 0x0008 : 0), 8);
      header.writeUInt16LE(entry.method, 10);
      header.writeUInt16LE(entry.dosTime, 12);
      header.writeUInt16LE(entry.dosDate, 14);
      header.writeUInt32LE(entry.crc, 16);
      header.writeUInt32LE(zip64 ? ZIP64_LIMIT : entry.compressedSize, 20);
      header.writeUInt32LE(zip64 ? ZIP64_LIMIT : entry.uncompressedSize, 24);
      header.writeUInt16LE(nameBytes.length, 28);
      header.writeUInt16LE(extra.length, 30);
      header.writeUInt32LE((0o100600 << 16) >>> 0, 38);
      header.writeUInt32LE(zip64 ? ZIP64_LIMIT : entry.localHeaderOffset, 42);
      await this.writeAtOffset(Buffer.concat([header, nameBytes, extra]));
    }
    const centralSize = this.state.offset - centralStart;
    const count = this.state.entries.length;
    const needsZip64 = centralStart >= ZIP64_LIMIT || centralSize >= ZIP64_LIMIT || count >= 0xffff;
    if (needsZip64) {
      const zip64End = Buffer.alloc(56);
      zip64End.writeUInt32LE(0x06064b50, 0);
      zip64End.writeBigUInt64LE(BigInt(44), 4);
      zip64End.writeUInt16LE(45, 12);
      zip64End.writeUInt16LE(45, 14);
      zip64End.writeBigUInt64LE(BigInt(count), 24);
      zip64End.writeBigUInt64LE(BigInt(count), 32);
      zip64End.writeBigUInt64LE(BigInt(centralSize), 40);
      zip64End.writeBigUInt64LE(BigInt(centralStart), 48);
      const locator = Buffer.alloc(20);
      locator.writeUInt32LE(0x06074b50, 0);
      locator.writeBigUInt64LE(BigInt(this.state.offset), 8);
      locator.writeUInt32LE(1, 16);
      await this.writeAtOffset(zip64End);
      await this.writeAtOffset(locator);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(needsZip64 ? 0xffff : count, 8);
    end.writeUInt16LE(needsZip64 ? 0xffff : count, 10);
    end.writeUInt32LE(needsZip64 ? ZIP64_LIMIT : centralSize, 12);
    end.writeUInt32LE(needsZip64 ? ZIP64_LIMIT : centralStart, 16);
    await this.writeAtOffset(end);
    await this.handle.sync();
    return { size: this.state.offset, entryCount: count };
  }

  async sync() {
    await this.handle.sync();
  }

  async close() {
    await this.handle.close();
  }
}

// Verify one entry of a finished archive by reading it back from disk.
// Returns { size, sha256 } of the uncompressed data; throws on mismatch.
export async function verifyZipEntry(path, entry, expectedSha256 = null) {
  const handle = await open(path, "r");
  try {
    const header = Buffer.alloc(30);
    const { bytesRead } = await handle.read(header, 0, 30, entry.localHeaderOffset);
    if (bytesRead !== 30 || header.readUInt32LE(0) !== 0x04034b50) {
      throw new Error(`Archive entry ${entry.name} has a damaged local header`);
    }
    const nameLength = header.readUInt16LE(26);
    const extraLength = header.readUInt16LE(28);
    const nameBuffer = Buffer.alloc(nameLength);
    await handle.read(nameBuffer, 0, nameLength, entry.localHeaderOffset + 30);
    if (nameBuffer.toString("utf8") !== entry.name) {
      throw new Error(`Archive entry name mismatch at offset ${entry.localHeaderOffset}`);
    }
    const dataStart = entry.localHeaderOffset + 30 + nameLength + extraLength;
    const hash = createHash("sha256");
    let crc = 0;
    let size = 0;
    if (entry.method === 0) {
      let remaining = entry.compressedSize;
      let position = dataStart;
      while (remaining > 0) {
        const chunk = Buffer.alloc(Math.min(8 * 1024 * 1024, remaining));
        const read = await handle.read(chunk, 0, chunk.length, position);
        if (!read.bytesRead) throw new Error(`Archive entry ${entry.name} is truncated`);
        const slice = chunk.subarray(0, read.bytesRead);
        hash.update(slice);
        crc = crc32Update(crc, slice);
        size += slice.length;
        position += slice.length;
        remaining -= slice.length;
      }
    } else if (entry.method === 8) {
      const compressed = Buffer.alloc(entry.compressedSize);
      let readTotal = 0;
      while (readTotal < compressed.length) {
        const read = await handle.read(compressed, readTotal, compressed.length - readTotal, dataStart + readTotal);
        if (!read.bytesRead) throw new Error(`Archive entry ${entry.name} is truncated`);
        readTotal += read.bytesRead;
      }
      const data = inflateRawSync(compressed);
      hash.update(data);
      crc = crc32Update(0, data);
      size = data.length;
    } else {
      throw new Error(`Archive entry ${entry.name} uses unsupported compression method ${entry.method}`);
    }
    if (size !== entry.uncompressedSize) throw new Error(`Archive entry ${entry.name} size mismatch`);
    if (crc !== entry.crc) throw new Error(`Archive entry ${entry.name} CRC mismatch`);
    const sha256 = hash.digest("hex");
    if (expectedSha256 && sha256 !== expectedSha256) {
      throw new Error(`Archive entry ${entry.name} checksum mismatch`);
    }
    return { size, sha256 };
  } finally {
    await handle.close();
  }
}
