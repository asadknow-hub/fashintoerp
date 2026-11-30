// Opens an automatic safety copy by hand, for the day the system itself
// cannot be used (the copies sit in the file storage, under "backups/").
//
//   BLOB_READ_WRITE_TOKEN=… npx tsx scripts/open-safety-copy.ts copy.json.gz.enc > copy.json
//
// The token is the file storage's own secret: the copies are locked with a
// key made from it (see src/lib/backup.ts).
import { createDecipheriv, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const [path] = process.argv.slice(2);
const secret = process.env.BLOB_READ_WRITE_TOKEN;
if (!path || !secret) {
  console.error("Usage: BLOB_READ_WRITE_TOKEN=… npx tsx scripts/open-safety-copy.ts <file> > copy.json");
  process.exit(1);
}
const file = readFileSync(path);
if (file.subarray(0, 5).toString() !== "ERPC1") {
  console.error("This is not a safety copy.");
  process.exit(1);
}
const key = createHash("sha256").update("erp safety copy v1:" + secret).digest();
const opener = createDecipheriv("aes-256-gcm", key, file.subarray(5, 17));
opener.setAuthTag(file.subarray(17, 33));
process.stdout.write(gunzipSync(Buffer.concat([opener.update(file.subarray(33)), opener.final()])));
