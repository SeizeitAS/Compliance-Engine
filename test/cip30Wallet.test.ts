/**
 * A real wallet signature (CE-21): Lace, 2026-11-23, a fresh test wallet on the Cardano testnet (network id 0), signing a
 * 32-byte test challenge. The other CIP-30 tests build their own COSE structures; this one pins what a real wallet produced.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyCip30Proof } from "../src/por/cip30.ts";

const fixture = {
  network: 0,
  address: "00af92956c35af3d46202c02389f31d0db4acac08d5f759c7f5328fb7539f611acc2d1358add52d6e5b8c6c58f1931795705be1896c62c8d4b",
  challenge: "e4e8f9c895197774c8ab370b1123abb84e9b8afc699a86e8509bb04e10fc9bb9",
  signature:
    "845882a3012704583900af92956c35af3d46202c02389f31d0db4acac08d5f759c7f5328fb7539f611acc2d1358add52d6e5b8c6c58f1931795705be1896c62c8d4b6761646472657373583900af92956c35af3d46202c02389f31d0db4acac08d5f759c7f5328fb7539f611acc2d1358add52d6e5b8c6c58f1931795705be1896c62c8d4ba166686173686564f45820e4e8f9c895197774c8ab370b1123abb84e9b8afc699a86e8509bb04e10fc9bb958406abdc16dff5ff1017cdffc8bf29e3c0d0982acb978fabc819644bdc77032360edc8455eef54a30c28d9759575f4664dda7ee49dc55643e16ca0698dbabeaad02",
  key: "a5010102583900af92956c35af3d46202c02389f31d0db4acac08d5f759c7f5328fb7539f611acc2d1358add52d6e5b8c6c58f1931795705be1896c62c8d4b03272006215820a3d1f32dbe3c5f0830dde50954895a3e372282d56b808a20d2a220479fd0a7c3",
};

/** Flip one bit in the byte at `at` (negative counts from the end). */
const flip = (hex: string, at: number): string => {
  const b = Buffer.from(hex, "hex");
  const i = at < 0 ? b.length + at : at;
  b[i] = b[i]! ^ 1;
  return b.toString("hex");
};

test("a real Lace testnet signature verifies", () => {
  const r = verifyCip30Proof(fixture);
  assert.equal(r.valid, true, JSON.stringify(r));
});

test("changing any byte of the real signature is rejected, except the name of the unsigned field", () => {
  // The unprotected header ({"hashed": false}) is not covered by the signature. Renaming its key only removes the field,
  // which means the same as false; every other byte matters.
  const name = fixture.signature.indexOf("a166686173686564f4") / 2 + 2;
  for (let i = 0; i < fixture.signature.length / 2; i++) {
    const unsignedName = i >= name && i < name + "hashed".length;
    assert.equal(verifyCip30Proof({ ...fixture, signature: flip(fixture.signature, i) }).valid, unsignedName, `byte ${i}`);
  }
});

test("another challenge, address, network or public key is rejected", () => {
  assert.equal(verifyCip30Proof({ ...fixture, challenge: flip(fixture.challenge, 0) }).valid, false);
  assert.equal(verifyCip30Proof({ ...fixture, address: flip(fixture.address, 5) }).valid, false);
  assert.equal(verifyCip30Proof({ ...fixture, network: 1 }).valid, false);
  assert.equal(verifyCip30Proof({ ...fixture, key: flip(fixture.key, -1) }).valid, false);
});
