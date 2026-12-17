import { createPrivateKey, sign } from "node:crypto";

const TOKEN_LIFETIME_SECONDS = 3600;
const base64Url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

// WeatherKit REST requires an ES256 JWT. ieee-p1363 produces the raw r||s signature that JWT expects.
export function appleDeveloperToken(env: NodeJS.ProcessEnv = process.env, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const { APPLE_TEAM_ID: teamId, APPLE_SERVICE_ID: serviceId, APPLE_KEY_ID: keyId, APPLE_PRIVATE_KEY: privateKey } = env;
  if (!teamId || !serviceId || !keyId || !privateKey) {
    throw new Error("APPLE_TEAM_ID, APPLE_SERVICE_ID, APPLE_KEY_ID and APPLE_PRIVATE_KEY must all be set");
  }
  const header = { alg: "ES256", kid: keyId, id: `${teamId}.${serviceId}` };
  const claims = { iss: teamId, iat: nowSeconds, exp: nowSeconds + TOKEN_LIFETIME_SECONDS, sub: serviceId };
  const unsigned = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(claims))}`;
  // Single-line env values (.env files, some secret stores) carry the key with literal \n sequences.
  const pem = privateKey.replace(/\\n/g, "\n");
  const signature = sign("sha256", Buffer.from(unsigned), { key: createPrivateKey(pem), dsaEncoding: "ieee-p1363" });
  return `${unsigned}.${base64Url(signature)}`;
}
