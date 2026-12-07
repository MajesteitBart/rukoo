// Known-answer vectors shared with the desktop and Android apps (fixtures/booking-vectors.json), and tamper checks.
import { describe, expect, it } from 'vitest';
import vectors from './fixtures/booking-vectors.json' with { type: 'json' };
import { fromBase64url as bytes, sha256, toBase64url, utf8 } from '../src/bytes.js';
import { GUEST_KEYS, SEAL_OVERHEAD, guestJson, keyId, open, seal, unwrapManageKey, wrapManageKey } from '../src/seal.js';
import { handleCheck, slugCheck } from '../src/input.js';

const [basic, unicode] = vectors.seal;
const text = (part) => toBase64url(part);
const openAs = (v, fields) =>
  open({ privatePkcs8: bytes(v.owner.privatePkcs8), handle: v.handle, bookingId: v.bookingId, ...fields });

describe('sealed guest details', () => {
  it('has the three vectors the contract asks for', () => {
    expect(vectors.version).toBe(1);
    expect(vectors.seal.map((v) => v.name)).toEqual(['basic', 'unicode', 'empty']);
    expect(SEAL_OVERHEAD).toBe(102);
  });

  it.each(vectors.seal.map((v) => [v.name, v]))('reproduces the %s vector exactly', async (name, v) => {
    expect(Object.keys(v.plaintext)).toEqual(GUEST_KEYS);
    expect(guestJson(v.plaintext)).toBe(v.plaintextJson);
    expect(v.aad).toBe(`rukoo/v1/booking:${v.handle}:${v.bookingId}`);
    expect(text(await keyId(bytes(v.owner.publicRaw)))).toBe(v.owner.keyId);
    const result = await seal({
      publicRaw: bytes(v.owner.publicRaw),
      handle: v.handle,
      bookingId: v.bookingId,
      plaintext: v.plaintext,
      ephemeral: { privatePkcs8: bytes(v.ephemeral.privatePkcs8), publicRaw: bytes(v.ephemeral.publicRaw) },
      nonce: bytes(v.nonce)
    });
    expect([result.ikm, result.key, result.blob].map(text)).toEqual([v.ikm, v.key, v.blob]);
    // Version 2, the owner's key id, the ephemeral public key and the nonce, then ciphertext and tag.
    const blob = bytes(v.blob);
    expect(blob[0]).toBe(0x02);
    const parts = [blob.slice(1, 9), blob.slice(9, 74), blob.slice(74, 86)].map(text);
    expect(parts).toEqual([v.owner.keyId, v.ephemeral.publicRaw, v.nonce]);
    expect(blob.length).toBe(utf8(v.plaintextJson).length + SEAL_OVERHEAD);
    const opened = await openAs(v, { blob });
    expect(opened).toBe(v.plaintextJson);
    expect(JSON.parse(opened)).toEqual(v.plaintext);
  });

  it('binds the blob to its handle, booking id and owner, and rejects a flipped bit', async () => {
    await expect(openAs(basic, { handle: 'other', blob: basic.blob })).rejects.toThrow();
    await expect(openAs(basic, { bookingId: unicode.bookingId, blob: basic.blob })).rejects.toThrow();
    const flipped = bytes(basic.blob);
    flipped[flipped.length - 1] ^= 1;
    await expect(openAs(basic, { blob: flipped })).rejects.toThrow();
    // Another vector's owner can't open it: the key id already says so.
    const stranger = { ...basic, owner: unicode.owner };
    await expect(openAs(stranger, { blob: basic.blob })).rejects.toThrow('another key');
  });

  it('uses a fresh ephemeral key and nonce for every booking', async () => {
    const { handle, bookingId, plaintext } = basic;
    const fresh = () => seal({ publicRaw: bytes(basic.owner.publicRaw), handle, bookingId, plaintext });
    const [one, two] = [await fresh(), await fresh()];
    expect(text(one.blob)).not.toBe(text(two.blob));
    expect(text(one.blob.slice(9, 74))).not.toBe(text(two.blob.slice(9, 74)));
    for (const sealed of [one, two]) expect(await openAs(basic, { blob: sealed.blob })).toBe(basic.plaintextJson);
  });

  it('wraps a manage key so only the same Idempotency-Key and booking open it', async () => {
    const wrapped = await wrapManageKey('retry-key-0123456789', 'Rf63vMqqWdS0MICDAHKmrw', 'secret-manage-key');
    expect(await unwrapManageKey('retry-key-0123456789', 'Rf63vMqqWdS0MICDAHKmrw', wrapped)).toBe('secret-manage-key');
    await expect(unwrapManageKey('retry-key-0123456780', 'Rf63vMqqWdS0MICDAHKmrw', wrapped)).rejects.toThrow();
    await expect(unwrapManageKey('retry-key-0123456789', 'AAAAAAAAAAAAAAAAAAAAAA', wrapped)).rejects.toThrow();
  });
});

describe('shared vectors', () => {
  it('names accounts as the desktop does, and sorts handles and slugs as the server does', async () => {
    for (const { email, acct } of vectors.acct) {
      expect(text(await sha256(utf8(email.trim().toLowerCase()))).slice(0, 16)).toBe(acct);
    }
    expect(vectors.acct[0]).toEqual({ email: 'Bart@Example.com', acct: 'FOZ2B43RaG2Xodx3' });
    for (const [check, set] of [[handleCheck, vectors.handles], [slugCheck, vectors.slugs]]) {
      for (const value of set.valid) expect(check(value), value).toBe(null);
      for (const value of set.invalid) expect(check(value), value).toBe('invalid');
      for (const value of set.reserved) expect(check(value), value).toBe('reserved');
    }
  });
});
