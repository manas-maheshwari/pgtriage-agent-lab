import { z } from "zod";

const StudyGrantSchema = z.object({
  version: z.literal(1),
  participantId: z.string().regex(/^[a-z0-9][a-z0-9_-]{2,63}$/),
  mode: z.literal("pilot"),
  expiresAt: z.number().int().positive(),
}).strict();

export type StudyGrant = z.infer<typeof StudyGrantSchema>;

export async function signStudyGrant(grant: StudyGrant, secret: string): Promise<string> {
  requireSecret(secret);
  const payload = base64UrlEncode(
    new TextEncoder().encode(JSON.stringify(StudyGrantSchema.parse(grant))),
  );
  const signature = await hmac(payload, secret);
  return `${payload}.${base64UrlEncode(signature)}`;
}

export async function verifyStudyGrant(
  token: string,
  secret: string,
  now = Date.now(),
): Promise<StudyGrant> {
  requireSecret(secret);
  const [payload, encodedSignature, extra] = token.split(".");
  if (!payload || !encodedSignature || extra !== undefined) throw new Error("Invalid study link.");
  const expected = await hmac(payload, secret);
  const supplied = base64UrlDecode(encodedSignature);
  if (expected.byteLength !== supplied.byteLength) throw new Error("Invalid study link.");
  let mismatch = 0;
  for (let index = 0; index < expected.byteLength; index += 1) {
    mismatch |= expected[index]! ^ supplied[index]!;
  }
  if (mismatch !== 0) throw new Error("Invalid study link.");
  const grant = StudyGrantSchema.parse(
    JSON.parse(new TextDecoder().decode(base64UrlDecode(payload))) as unknown,
  );
  if (grant.expiresAt <= now) throw new Error("Study link expired.");
  return grant;
}

function requireSecret(secret: string): void {
  if (new TextEncoder().encode(secret).byteLength < 32) {
    throw new Error("REVIEWER_STUDY_SECRET must be at least 32 bytes.");
  }
}

async function hmac(payload: string, secret: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)),
  );
}

function base64UrlEncode(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function base64UrlDecode(value: string): Uint8Array {
  const padded = value.replaceAll("-", "+").replaceAll("_", "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
