import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

// A webhook is from Shopify only if its X-Shopify-Hmac-Sha256 header is the
// HMAC-SHA256 of the request body exactly as it arrived (before any parsing),
// made with the app's client secret, in base64. Compared in constant time.
export function webhookSigned(rawBody: string | Buffer, header: string | null, secret: string) {
  if (!secret || !header) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  let given: Buffer;
  try {
    given = Buffer.from(header.trim(), "base64");
  } catch {
    return false;
  }
  return given.length === expected.length && timingSafeEqual(given, expected);
}
