import { cacheLife, cacheTag } from "next/cache";

// Every page is held by the browser for a short while, so it can be shown
// again at once (a page seen a moment ago, or one fetched while the mouse
// was still on its link). <Fresh> quietly fetches the latest behind a held
// page whenever it is more than a moment old, and saving anything throws
// every held page away (see pagesChanged() in lib/changed).
//
// Five minutes is the shortest life with which a page that needs nothing
// from its address (the dashboard, the customers…) can be fetched in one
// trip. Links fetch nothing until they are pointed at (see IntentLink), so
// this does not make the browser fetch the whole menu behind the scenes.
const pageLife = { stale: 300 };
export const PAGES = "pages";

// Called first thing by every page.
export function heldPage() {
  cacheLife(pageLife);
  cacheTag(PAGES);
}

// The server's clock at the moment a page was put together: <Fresh> uses it
// to tell how old the copy on the screen is.
export const builtAt = () => Date.now();
