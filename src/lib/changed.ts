import "server-only";
import { refresh, updateTag } from "next/cache";
import { PAGES } from "./page-life";

// Called by every action that saved something: every page the browser was
// holding is thrown away, and the one on the screen is put together again.
export function pagesChanged() {
  updateTag(PAGES);
  refresh();
}
