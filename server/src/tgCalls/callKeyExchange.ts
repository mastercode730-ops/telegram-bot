import {
  compareBuffersConstantTime,
  concat,
  DH_PRIME_BYTES,
  generateDhPrivateExponent,
  modExp,
  readBigIntFromBuffer,
  readBufferFromBigInt,
  sha1,
  sha256,
  validateDhParameters,
  validateDhPublicValue,
} from './helpers.js';

const SHA256_HASH_BYTES = 32;
const FINGERPRINT_BYTES = 8;

// Standard Telegram call verification emojis (subset of 64 distinct emojis for visual confirmation)
const EMOJIS = [
  '🐶','🐱','🐭','🐹','🐰','🦊','🐻','🐼','🐨','🐯','🦁','🐮','🐷','🐸','🐵','🐔',
  '🐧','🐦','🦆','🦅','🦉','🦇','🐺','🐗','🐴','🦄','🐝','🐛','🦋','🐌','🐞','🐜',
  '🐢','🐍','🦎','🦖','🐙','🦑','🦐','🦀','🐡','🐠','🐟','🐬','🐳','🦈','🐊','🐅',
  '🐆','🦓','🦍','🐘','🦏','🐪','🦒','🦘','🐃','🐂','🐄','🐎','🐖','🐏','🐑','🦙',
];

export type CallDhConfig = {
  p: Uint8Array;
  g: number;
  random: Uint8Array;
};

export class CallKeyExchange {
  private prime?: bigint;
  private privateExponent?: bigint;
  private gA?: bigint;
  private gAHash?: Uint8Array;
  private key?: Uint8Array;
  private keyFingerprint?: string;
  private isConfirmationStarted = false;
  private isKeyVerified = false;

  constructor(private isOutgoing: boolean) {}

  destroy() {
    this.key?.fill(0);
    this.key = undefined;
    this.privateExponent = undefined;
    this.isKeyVerified = false;
  }

  requestCall({ p, g, random }: CallDhConfig): Uint8Array {
    const prime = validateDhParameters(p, g);
    const privateExponent = generateDhPrivateExponent(prime, random);

    const gA = modExp(BigInt(g), privateExponent, prime);
    validateDhPublicValue(gA, prime, 'g_a');

    this.gA = gA;
    this.prime = prime;
    this.privateExponent = privateExponent;

    return sha256(readBufferFromBigInt(gA, DH_PRIME_BYTES, false));
  }

  acceptCall({ p, g, random }: CallDhConfig, gAHash: Uint8Array): Uint8Array {
    if (gAHash.length !== SHA256_HASH_BYTES) {
      throw new Error('Invalid phone call gA hash');
    }
    this.gAHash = gAHash.slice();

    const prime = validateDhParameters(p, g);
    const privateExponent = generateDhPrivateExponent(prime, random);

    const gB = modExp(BigInt(g), privateExponent, prime);
    validateDhPublicValue(gB, prime, 'g_b');

    this.prime = prime;
    this.privateExponent = privateExponent;

    return readBufferFromBigInt(gB, DH_PRIME_BYTES, false);
  }

  confirmCall({
    peerValue,
    expectedKeyFingerprint,
  }: {
    peerValue: Uint8Array;
    expectedKeyFingerprint?: string;
  }) {
    if (!this.privateExponent || !this.prime) {
      throw new Error('DH values not set');
    }
    if (this.isConfirmationStarted) {
      throw new Error('Phone call key exchange already started');
    }
    this.isConfirmationStarted = true;

    const peerPublicValue = readBigIntFromBuffer(peerValue, false);
    if (this.isOutgoing) {
      validateDhPublicValue(peerPublicValue, this.prime, 'g_b');
    } else {
      if (expectedKeyFingerprint === undefined) {
        throw new Error('Missing phone call key fingerprint');
      }
      if (!compareBuffersConstantTime(sha256(peerValue), this.gAHash!)) {
        throw new Error('Phone call gA hash mismatch');
      }
      validateDhPublicValue(peerPublicValue, this.prime, 'g_a');
    }

    const key = readBufferFromBigInt(modExp(peerPublicValue, this.privateExponent, this.prime), DH_PRIME_BYTES, false);
    const keyHash = sha1(key);
    const keyFingerprint = readBigIntFromBuffer(keyHash.slice(-FINGERPRINT_BYTES), true, true).toString();

    if (expectedKeyFingerprint !== undefined && keyFingerprint !== expectedKeyFingerprint) {
      throw new Error('Phone call key fingerprint mismatch');
    }

    const gA = this.isOutgoing ? readBufferFromBigInt(this.gA!, DH_PRIME_BYTES, false) : peerValue;
    const hash = sha256(concat(key, gA));
    const emojis: string[] = [];
    for (let off = 0; off < 32; off += 8) {
      const part = readBigIntFromBuffer(hash.subarray(off, off + 8), false);
      emojis.push(EMOJIS[Number((part & 0x7fffffffffffffffn) % BigInt(EMOJIS.length))]);
    }

    this.key = key;
    this.keyFingerprint = keyFingerprint;
    this.isKeyVerified = expectedKeyFingerprint !== undefined;

    return { gA, keyFingerprint, emojis: emojis.join('') };
  }

  verifyKeyFingerprint(expectedKeyFingerprint: string) {
    if (!this.keyFingerprint) throw new Error('Phone call key fingerprint is not set');
    if (this.keyFingerprint !== expectedKeyFingerprint) {
      throw new Error('Phone call key fingerprint mismatch');
    }
    this.isKeyVerified = true;
  }

  getVerifiedKey(): Uint8Array | undefined {
    return this.isKeyVerified ? this.key : undefined;
  }
}
