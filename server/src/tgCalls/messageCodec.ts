import { gunzipSync, gzipSync } from 'node:zlib';
import { bufferFromUtf8, bufferToUtf8, readUint32LE } from './helpers.js';

const MAX_MESSAGE_BYTES = 2 * 1024 * 1024;
const GZIP_MAGIC_0 = 0x1f;
const GZIP_MAGIC_1 = 0x8b;
const GZIP_FOOTER_BYTES = 8;
const GZIP_SIZE_BYTES = 4;

export function encodeSignalingMessage(message: unknown): Uint8Array {
  return new Uint8Array(gzipSync(bufferFromUtf8(JSON.stringify(message))));
}

export function decodeSignalingMessage(payload: Uint8Array): unknown {
  try {
    return JSON.parse(bufferToUtf8(inflate(payload)));
  } catch {
    return undefined;
  }
}

function inflate(payload: Uint8Array): Uint8Array {
  if (payload[0] !== GZIP_MAGIC_0 || payload[1] !== GZIP_MAGIC_1) {
    if (payload.length > MAX_MESSAGE_BYTES) throw new Error('Signaling message is too large');
    return payload;
  }
  if (payload.length < GZIP_FOOTER_BYTES) throw new Error('Signaling message is truncated');
  const size = readUint32LE(payload, payload.length - GZIP_SIZE_BYTES);
  if (!size || size > MAX_MESSAGE_BYTES) throw new Error('Signaling message is too large');
  const inflated = new Uint8Array(gunzipSync(payload, { maxOutputLength: MAX_MESSAGE_BYTES }));
  if (inflated.length !== size) throw new Error('Signaling message size mismatch');
  return inflated;
}
