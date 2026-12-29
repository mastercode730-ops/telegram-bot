import {
  aesCtrDecrypt,
  aesCtrEncrypt,
  compareBuffersConstantTime,
  concat,
  readUint32BE,
  sha256,
  writeUint32BE,
} from './helpers.js';

export const CALL_KEY_BYTES = 256;

const SEQ_BYTES = 4;
const MSG_KEY_BYTES = 16;
const MIN_PACKET_BYTES = MSG_KEY_BYTES + SEQ_BYTES + 1;
const MAX_PACKET_BYTES = 128 * 1024;
const REPLAY_WINDOW = 64;
const KEY_OFFSET = 128;
const KEY_ROLE_SHIFT = 8;
const MSG_KEY_SALT_OFFSET = 88;
const MSG_KEY_SALT_BYTES = 32;

export class PacketCipher {
  private key: Uint8Array;
  private outboundSeq = 0;
  private maxInboundSeq = 0;
  private inboundSeqs = new Set<number>();

  constructor(key: Uint8Array, private isOutgoing: boolean) {
    if (key.length !== CALL_KEY_BYTES) {
      throw new Error(`Call key must be ${CALL_KEY_BYTES} bytes`);
    }
    this.key = key.slice();
  }

  destroy() {
    this.key.fill(0);
  }

  encrypt(payload: Uint8Array): Uint8Array<ArrayBuffer> {
    const plaintext = new Uint8Array(SEQ_BYTES + payload.length);
    writeUint32BE(plaintext, ++this.outboundSeq);
    plaintext.set(payload, SEQ_BYTES);

    const msgKey = this.computeMsgKey(plaintext, true);
    const { key, iv } = this.deriveAesKey(msgKey, true);
    return concat(msgKey, aesCtrEncrypt(key, iv, plaintext));
  }

  decrypt(packet: Uint8Array): Uint8Array | undefined {
    if (packet.length < MIN_PACKET_BYTES || packet.length > MAX_PACKET_BYTES) {
      return undefined;
    }

    const msgKey = packet.slice(0, MSG_KEY_BYTES);
    const { key, iv } = this.deriveAesKey(msgKey, false);
    const plaintext = aesCtrDecrypt(key, iv, packet.slice(MSG_KEY_BYTES));

    if (!compareBuffersConstantTime(msgKey, this.computeMsgKey(plaintext, false))) {
      return undefined;
    }

    const seq = readUint32BE(plaintext);
    if (!seq || seq <= this.maxInboundSeq - REPLAY_WINDOW || this.inboundSeqs.has(seq)) {
      return undefined;
    }
    this.markInboundSeq(seq);

    return plaintext.slice(SEQ_BYTES);
  }

  private computeMsgKey(plaintext: Uint8Array, isOwn: boolean): Uint8Array {
    const offset = MSG_KEY_SALT_OFFSET + this.getKeyOffset(isOwn);
    const hash = sha256(concat(this.key.slice(offset, offset + MSG_KEY_SALT_BYTES), plaintext));
    return hash.slice(8, 24);
  }

  private deriveAesKey(msgKey: Uint8Array, isOwn: boolean) {
    const offset = this.getKeyOffset(isOwn);
    const sha256a = sha256(concat(msgKey, this.key.slice(offset, offset + 36)));
    const sha256b = sha256(concat(this.key.slice(offset + 40, offset + 76), msgKey));
    return {
      key: concat(sha256a.slice(0, 8), sha256b.slice(8, 24), sha256a.slice(24, 32)),
      iv: concat(sha256b.slice(0, 4), sha256a.slice(8, 16), sha256b.slice(24, 28)),
    };
  }

  private getKeyOffset(isOwn: boolean) {
    return KEY_OFFSET + (this.isOutgoing === isOwn ? 0 : KEY_ROLE_SHIFT);
  }

  private markInboundSeq(seq: number) {
    this.inboundSeqs.add(seq);
    if (seq > this.maxInboundSeq) this.maxInboundSeq = seq;
    const minSeq = this.maxInboundSeq - REPLAY_WINDOW;
    for (const item of this.inboundSeqs) {
      if (item <= minSeq) this.inboundSeqs.delete(item);
    }
  }
}
