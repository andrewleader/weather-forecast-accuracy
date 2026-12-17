import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";
import { appleDeveloperToken } from "./apple.js";

test("Apple developer token is a verifiable ES256 JWT with the required header and claims", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const env = { APPLE_TEAM_ID: "TEAM123456", APPLE_SERVICE_ID: "com.example.weather", APPLE_KEY_ID: "KEY1234567", APPLE_PRIVATE_KEY: pem.replace(/\n/g, "\\n") };
  const token = appleDeveloperToken(env, 1_000);
  const [header, claims, signature] = token.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(header, "base64url").toString()), { alg: "ES256", kid: "KEY1234567", id: "TEAM123456.com.example.weather" });
  assert.deepEqual(JSON.parse(Buffer.from(claims, "base64url").toString()), { iss: "TEAM123456", iat: 1000, exp: 4600, sub: "com.example.weather" });
  assert.ok(verify("sha256", Buffer.from(`${header}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")));
  assert.throws(() => appleDeveloperToken({}, 1_000), /APPLE_TEAM_ID/);
});
