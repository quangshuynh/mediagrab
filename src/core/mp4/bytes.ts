/**
 * Minimal ISO base media file format (MP4) box reading and writing.
 *
 * Boxes are `size(32) type(4cc) payload`, or `1 type largesize(64) payload`
 * for boxes over 4 GiB. Full boxes start their payload with version(8) and
 * flags(24).
 */

export type Bytes = Uint8Array<ArrayBuffer>;

export function fourcc(type: string): Bytes {
  const bytes = new Uint8Array(4);
  for (let index = 0; index < 4; index++) bytes[index] = type.charCodeAt(index) & 0xff;
  return bytes;
}

export function concatBytes(parts: readonly Uint8Array[]): Bytes {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

/** Big-endian field writer for box payloads. */
export class ByteWriter {
  private buffer = new Uint8Array(256);
  private view = new DataView(this.buffer.buffer);
  length = 0;

  private reserve(size: number): void {
    if (this.length + size <= this.buffer.byteLength) return;
    let capacity = this.buffer.byteLength * 2;
    while (capacity < this.length + size) capacity *= 2;
    const next = new Uint8Array(capacity);
    next.set(this.buffer.subarray(0, this.length));
    this.buffer = next;
    this.view = new DataView(next.buffer);
  }

  u8(value: number): this {
    this.reserve(1);
    this.view.setUint8(this.length, value);
    this.length += 1;
    return this;
  }

  u16(value: number): this {
    this.reserve(2);
    this.view.setUint16(this.length, value);
    this.length += 2;
    return this;
  }

  u24(value: number): this {
    return this.u8((value >>> 16) & 0xff).u16(value & 0xffff);
  }

  u32(value: number): this {
    this.reserve(4);
    this.view.setUint32(this.length, value >>> 0);
    this.length += 4;
    return this;
  }

  i32(value: number): this {
    this.reserve(4);
    this.view.setInt32(this.length, value);
    this.length += 4;
    return this;
  }

  u64(value: number): this {
    this.reserve(8);
    this.view.setBigUint64(this.length, BigInt(Math.max(0, Math.trunc(value))));
    this.length += 8;
    return this;
  }

  bytes(value: Uint8Array): this {
    this.reserve(value.byteLength);
    this.buffer.set(value, this.length);
    this.length += value.byteLength;
    return this;
  }

  zeros(count: number): this {
    this.reserve(count);
    this.buffer.fill(0, this.length, this.length + count);
    this.length += count;
    return this;
  }

  done(): Bytes {
    return this.buffer.slice(0, this.length);
  }
}

export function box(type: string, ...payload: Uint8Array[]): Bytes {
  const size = 8 + payload.reduce((sum, part) => sum + part.byteLength, 0);
  const header = new ByteWriter().u32(size).bytes(fourcc(type)).done();
  return concatBytes([header, ...payload]);
}

export function fullBox(type: string, version: number, flags: number, ...payload: Uint8Array[]) {
  return box(type, new ByteWriter().u8(version).u24(flags).done(), ...payload);
}

export interface BoxRef {
  type: string;
  /** Offset of the box header within the scanned bytes. */
  start: number;
  /** Offset of the payload (after the header). */
  payload: number;
  /** Offset just past the box. */
  end: number;
}

/** Lists the boxes in `bytes[start, end)`. Stops at a truncated or malformed box. */
export function readBoxes(bytes: Uint8Array, start = 0, end = bytes.byteLength): BoxRef[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const boxes: BoxRef[] = [];
  let offset = start;
  while (offset + 8 <= end) {
    let size = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    let header = 8;
    if (size === 1) {
      if (offset + 16 > end) break;
      size = Number(view.getBigUint64(offset + 8));
      header = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < header || offset + size > end) break;
    boxes.push({ type, start: offset, payload: offset + header, end: offset + size });
    offset += size;
  }
  return boxes;
}

/** Finds a box by path (for example ["moov", "trak"]) below `bytes[start, end)`. */
export function findBox(
  bytes: Uint8Array,
  path: readonly string[],
  start = 0,
  end = bytes.byteLength,
): BoxRef | null {
  let range: { payload: number; end: number } = { payload: start, end };
  let found: BoxRef | null = null;
  for (const type of path) {
    found = readBoxes(bytes, range.payload, range.end).find((entry) => entry.type === type) ?? null;
    if (!found) return null;
    range = found;
  }
  return found;
}

export function readU32(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset);
}

export function readI32(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(offset);
}

export function readU64(bytes: Uint8Array, offset: number): number {
  return Number(
    new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(offset),
  );
}

export function readU16(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset);
}
