// #725: Google's signature on the Android app's ID tokens, checked with node:crypto against keys
// fetched from Google and kept as long as its Cache-Control allows.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import test from "node:test";
import { createGoogleKeys, maxAgeSeconds, readJwks, readSignedToken, UNKNOWN_KEY_REFETCH_MS, verifyGoogleIdToken } from "./google-id-token";

const CERTS = "https://www.googleapis.com/oauth2/v3/certs";
const CLAIMS = { iss: "https://accounts.google.com", sub: "1234", email: "someone@gmail.com" };

function keyPair(kid: string) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { kid, privateKey, jwk: { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" } };
}
const google = keyPair("google-1");
const rotated = keyPair("google-2");
const stranger = keyPair("stranger");

const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function signToken(privateKey: KeyObject, header: Record<string, unknown>, claims: Record<string, unknown> = CLAIMS) {
  const signed = `${part(header)}.${part(claims)}`;
  return `${signed}.${sign("RSA-SHA256", Buffer.from(signed), privateKey).toString("base64url")}`;
}
const googleToken = (claims?: Record<string, unknown>) => signToken(google.privateKey, { alg: "RS256", kid: google.kid, typ: "JWT" }, claims);

/** Google's certs endpoint, counting fetches, with the keys and Cache-Control a test sets. */
function certsEndpoint(jwks: object[], cacheControl = "public, max-age=19858, must-revalidate, no-transform") {
  const state = { jwks, cacheControl, status: 200, fetched: 0, fail: false };
  const fetch = async (url: string) => {
    assert.equal(url, CERTS);
    state.fetched += 1;
    if (state.fail) throw new TypeError("fetch failed");
    return new Response(JSON.stringify({ keys: state.jwks }), { status: state.status, headers: { "cache-control": state.cacheControl } });
  };
  return { state, fetch };
}

test("max-age from Cache-Control says how long the keys are kept", () => {
  assert.equal(maxAgeSeconds("public, max-age=19858, must-revalidate, no-transform"), 19858);
  assert.equal(maxAgeSeconds("Max-Age=60"), 60);
  assert.equal(maxAgeSeconds("no-store, max-age=60"), 0);
  assert.equal(maxAgeSeconds("no-cache"), 0);
  assert.equal(maxAgeSeconds("max-age=-1"), 0);
  assert.equal(maxAgeSeconds("max-age=abc"), 0);
  assert.equal(maxAgeSeconds(null), 0);
});

test("only RSA signing keys with a kid are read from the key set", () => {
  const keys = readJwks({
    keys: [
      google.jwk,
      { ...rotated.jwk, alg: undefined, use: undefined },
      { ...stranger.jwk, use: "enc" },
      { ...stranger.jwk, kid: "hs", alg: "HS256" },
      { kty: "EC", kid: "ec", crv: "P-256", x: "x", y: "y" },
      { ...google.jwk, kid: undefined },
      null,
    ],
  });
  assert.deepEqual([...keys.keys()].sort(), ["google-1", "google-2"]);
  assert.equal(readJwks(null).size, 0);
  assert.equal(readJwks({ keys: "none" }).size, 0);
});

test("a token is read only when it's three base64url parts with an RS256 header that names a key", () => {
  assert.equal(readSignedToken(googleToken())?.kid, "google-1");
  assert.deepEqual(readSignedToken(googleToken())?.claims, CLAIMS);
  for (const bad of [
    null,
    42,
    "",
    "a.b",
    `${googleToken()}.extra`,
    `${googleToken()}=`,
    signToken(google.privateKey, { alg: "none", kid: google.kid }),
    signToken(google.privateKey, { alg: "HS256", kid: google.kid }),
    signToken(google.privateKey, { alg: "RS256" }),
    `${part({ alg: "RS256", kid: "k" })}.${part([1, 2])}.c2ln`,
    `${part({ alg: "RS256", kid: "k" })}.bm90IGpzb24.c2ln`,
    `${googleToken()}${"A".repeat(9000)}`,
  ]) {
    assert.equal(readSignedToken(bad), null, String(bad).slice(0, 40));
  }
});

test("Google's signature passes; another key's, a changed claim or a key Google doesn't have doesn't", async () => {
  const { fetch } = certsEndpoint([google.jwk, rotated.jwk]);
  const keys = createGoogleKeys({ url: CERTS, fetch });
  assert.deepEqual(await verifyGoogleIdToken(googleToken(), keys), { ok: true, claims: CLAIMS });
  assert.deepEqual(await verifyGoogleIdToken(signToken(rotated.privateKey, { alg: "RS256", kid: rotated.kid }), keys), { ok: true, claims: CLAIMS });

  // Signed by someone else under Google's key ID.
  const forged = signToken(stranger.privateKey, { alg: "RS256", kid: google.kid });
  assert.deepEqual(await verifyGoogleIdToken(forged, keys), { ok: false, reason: "signature" });
  // Google's signature, with the claims changed afterwards.
  const [header, , signature] = googleToken().split(".");
  const changed = `${header}.${part({ ...CLAIMS, email: "victim@gmail.com" })}.${signature}`;
  assert.deepEqual(await verifyGoogleIdToken(changed, keys), { ok: false, reason: "signature" });
  // A key Google never published.
  assert.deepEqual(await verifyGoogleIdToken(signToken(stranger.privateKey, { alg: "RS256", kid: stranger.kid }), keys), { ok: false, reason: "signature" });
  assert.deepEqual(await verifyGoogleIdToken("not a token", keys), { ok: false, reason: "malformed" });
});

test("the keys are kept as long as Cache-Control allows, then fetched again", async () => {
  let clock = 1_000_000;
  const { state, fetch } = certsEndpoint([google.jwk], "public, max-age=600");
  const keys = createGoogleKeys({ url: CERTS, fetch, now: () => clock });
  // Requests at the same moment share one fetch.
  const [first, second] = await Promise.all([verifyGoogleIdToken(googleToken(), keys), verifyGoogleIdToken(googleToken(), keys)]);
  assert.equal(first.ok && second.ok, true);
  assert.equal(state.fetched, 1);
  clock += 599_000;
  assert.equal((await verifyGoogleIdToken(googleToken(), keys)).ok, true);
  assert.equal(state.fetched, 1);
  clock += 1_000;
  assert.equal((await verifyGoogleIdToken(googleToken(), keys)).ok, true);
  assert.equal(state.fetched, 2);

  // Without max-age, nothing is kept.
  state.cacheControl = "no-cache";
  clock += 600_000;
  await verifyGoogleIdToken(googleToken(), keys);
  await verifyGoogleIdToken(googleToken(), keys);
  assert.equal(state.fetched, 4);
});

test("a key it doesn't know makes it look again, at most once a minute, since Google publishes a key before signing with it", async () => {
  let clock = 5_000_000;
  const { state, fetch } = certsEndpoint([google.jwk]);
  const keys = createGoogleKeys({ url: CERTS, fetch, now: () => clock });
  assert.equal((await verifyGoogleIdToken(googleToken(), keys)).ok, true);
  const next = signToken(rotated.privateKey, { alg: "RS256", kid: rotated.kid });
  // Fetched within the last minute: not asked again yet.
  assert.deepEqual(await verifyGoogleIdToken(next, keys), { ok: false, reason: "signature" });
  assert.equal(state.fetched, 1);

  state.jwks = [google.jwk, rotated.jwk];
  clock += UNKNOWN_KEY_REFETCH_MS;
  assert.equal((await verifyGoogleIdToken(next, keys)).ok, true);
  assert.equal(state.fetched, 2);
  // A token naming a key Google doesn't have asks again only once a minute, so it can't make every request fetch.
  const unknown = signToken(stranger.privateKey, { alg: "RS256", kid: stranger.kid });
  for (let i = 0; i < 5; i += 1) assert.deepEqual(await verifyGoogleIdToken(unknown, keys), { ok: false, reason: "signature" });
  assert.equal(state.fetched, 2);
});

test("when Google's keys can't be fetched, the answer says so, and stale keys aren't used", async () => {
  let clock = 9_000_000;
  const { state, fetch } = certsEndpoint([google.jwk], "max-age=60");
  const keys = createGoogleKeys({ url: CERTS, fetch, now: () => clock });
  const errors: unknown[] = [];
  const consoleError = console.error;
  console.error = (...args: unknown[]) => void errors.push(args);
  try {
    state.fail = true;
    assert.deepEqual(await verifyGoogleIdToken(googleToken(), keys), { ok: false, reason: "keys-unavailable" });
    state.fail = false;
    state.status = 503;
    assert.deepEqual(await verifyGoogleIdToken(googleToken(), keys), { ok: false, reason: "keys-unavailable" });
    state.status = 200;
    state.jwks = [];
    assert.deepEqual(await verifyGoogleIdToken(googleToken(), keys), { ok: false, reason: "keys-unavailable" });
    state.jwks = [google.jwk];
    assert.equal((await verifyGoogleIdToken(googleToken(), keys)).ok, true);
    clock += 61_000;
    state.fail = true;
    assert.deepEqual(await verifyGoogleIdToken(googleToken(), keys), { ok: false, reason: "keys-unavailable" });
  } finally {
    console.error = consoleError;
  }
  assert.equal(errors.length, 4);
});
