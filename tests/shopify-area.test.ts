// The area read out of a Shopify address whose "City" is the emirate.
// No database, no browser:  npx tsx tests/shopify-area.test.ts
import { areaInLines } from "../src/lib/shopify/area";

let passed = 0;
let failed = 0;
function check(what: string, got: unknown, wanted: unknown) {
  if (got === wanted) passed++;
  else {
    failed++;
    console.log(`FAILED ${what}: got ${JSON.stringify(got)}, wanted ${JSON.stringify(wanted)}`);
  }
}

check("in the first line", areaInLines("Dubai", ["Villa 3, Al Barsha 1", ""]), "Al Barsha");
check("in the second line", areaInLines("Dubai", ["Villa 3, Street 5", "Dubai Marina"]), "Dubai Marina");
check("any case and punctuation", areaInLines("Dubai", ["flat 12, AL-BARSHA, near the mall", null]), "Al Barsha");
check("the longer name wins", areaInLines("Dubai", ["Dubai Investment Park, Deira road", ""]), "Dubai Investment Park");
check("the first named wins between equals", areaInLines("Dubai", ["Al Warqa, towards Al Nahda", ""]), "Al Warqa");
check("whole words only", areaInLines("Dubai", ["Madeira Tower, flat 2", ""]), null);
check("not across two lines", areaInLines("Dubai", ["Tower 2, Dubai", "Marina view"]), null);
check("none named", areaInLines("Dubai", ["asd", ""]), null);
check("nothing at all", areaInLines("Dubai", [null, undefined]), null);
check("only that emirate's areas", areaInLines("Sharjah", ["Villa 3, Al Barsha", ""]), null);
check("another emirate", areaInLines("Sharjah", ["Building 4, Al Majaz 2", ""]), "Al Majaz");
check("an emirate the ERP has no list for", areaInLines("Nowhere", ["Al Barsha", ""]), null);

console.log(`${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
