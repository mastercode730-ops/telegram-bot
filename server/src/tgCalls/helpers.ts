import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const DH_PRIME_BYTES = 256;

export function sha1(data: Uint8Array): Uint8Array {
  return new Uint8Array(createHash('sha1').update(data).digest());
}

export function sha256(data: Uint8Array): Uint8Array {
  return new Uint8Array(createHash('sha256').update(data).digest());
}

export function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

export function compareBuffersConstantTime(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function buffersEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function copy(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(data.length));
  out.set(data);
  return out;
}

export function readUint16BE(buf: Uint8Array, offset = 0): number {
  return ((buf[offset] << 8) | buf[offset + 1]) >>> 0;
}

export function writeUint16BE(buf: Uint8Array, value: number, offset = 0): void {
  buf[offset] = (value >>> 8) & 0xff;
  buf[offset + 1] = value & 0xff;
}

export function readUint32BE(buf: Uint8Array, offset = 0): number {
  return ((buf[offset] << 24) | (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3]) >>> 0;
}

export function writeUint32BE(buf: Uint8Array, value: number, offset = 0): void {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

export function readUint32LE(buf: Uint8Array, offset = 0): number {
  return (buf[offset] | (buf[offset + 1] << 8) | (buf[offset + 2] << 16) | (buf[offset + 3] << 24)) >>> 0;
}

export function writeUint32LE(buf: Uint8Array, value: number, offset = 0): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
  buf[offset + 2] = (value >>> 16) & 0xff;
  buf[offset + 3] = (value >>> 24) & 0xff;
}

export function bufferFromUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function bufferToUtf8(buf: Uint8Array): string {
  return new TextDecoder().decode(buf);
}

export function aesCtrEncrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  const cipher = createCipheriv('aes-256-ctr', key, iv);
  return new Uint8Array(Buffer.concat([cipher.update(data), cipher.final()]));
}

export function aesCtrDecrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  const decipher = createDecipheriv('aes-256-ctr', key, iv);
  return new Uint8Array(Buffer.concat([decipher.update(data), decipher.final()]));
}

export function readBigIntFromBuffer(buf: Uint8Array, little = true, signed = false): bigint {
  const bytes = little ? Uint8Array.from(buf).reverse() : buf;
  let hex = Buffer.from(bytes).toString('hex');
  if (!hex) return 0n;
  let val = BigInt('0x' + hex);
  if (signed && bytes.length > 0 && (bytes[0] & 0x80) !== 0) {
    val -= 1n << BigInt(bytes.length * 8);
  }
  return val;
}

export function readBufferFromBigInt(value: bigint, byteLength: number, little = true): Uint8Array<ArrayBuffer> {
  if (value < 0n) throw new Error('BigInt must be non-negative');
  let hex = value.toString(16);
  if (hex.length % 2 !== 0) hex = '0' + hex;
  const raw = Buffer.from(hex, 'hex');
  if (raw.length > byteLength) throw new Error('BigInt overflows byte length');
  const out = new Uint8Array(new ArrayBuffer(byteLength));
  out.set(raw, byteLength - raw.length);
  if (little) out.reverse();
  return out;
}

export function modExp(base: bigint, exp: bigint, mod: bigint): bigint {
  if (mod <= 0n) throw new Error('Modulus must be positive');
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if ((e & 1n) === 1n) result = (result * b) % mod;
    e >>= 1n;
    b = (b * b) % mod;
  }
  return result;
}

export function validateDhParameters(p: Uint8Array, g: number): bigint {
  if (p.length !== DH_PRIME_BYTES) {
    throw new Error(`Invalid DH prime length: ${p.length}`);
  }
  if (![2, 3, 4, 5, 6, 7].includes(g)) {
    throw new Error(`Unsupported DH generator g=${g}`);
  }
  const prime = readBigIntFromBuffer(p, false);
  if (prime <= (1n << 2047n)) {
    throw new Error('DH prime must be 2048-bit');
  }
  return prime;
}

export function validateDhPublicValue(val: bigint, prime: bigint, label: string): void {
  const min = 1n << (2048n - 64n);
  const max = prime - min;
  if (val <= 1n || val >= prime - 1n || val < min || val > max) {
    throw new Error(`Unsafe DH public value (${label})`);
  }
}

export function generateDhPrivateExponent(prime: bigint, serverRandom: Uint8Array): bigint {
  const local = randomBytes(DH_PRIME_BYTES);
  const mixed = new Uint8Array(DH_PRIME_BYTES);
  for (let i = 0; i < DH_PRIME_BYTES; i++) {
    mixed[i] = local[i] ^ (serverRandom[i % Math.max(1, serverRandom.length)] ?? 0);
  }
  let exp = readBigIntFromBuffer(mixed, false) % (prime - 2n);
  if (exp < 2n) exp += 2n;
  return exp;
}

// CRC32C (Castagnoli) table for software SCTP checksums
const CRC32C_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i;
    for (let j = 0; j < 8; j++) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0x82f63b78 : crc >>> 1;
    }
    table[i] = crc >>> 0;
  }
  return table;
})();

export function crc32c(data: Uint8Array, initial = 0): number {
  let crc = (~initial) >>> 0;
  for (let i = 0; i < data.length; i++) {
    crc = CRC32C_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (~crc) >>> 0;
}

export function crc32cParts(parts: Uint8Array[]): number {
  let crc = 0;
  for (const part of parts) {
    crc = crc32c(part, crc);
  }
  return crc;
}
