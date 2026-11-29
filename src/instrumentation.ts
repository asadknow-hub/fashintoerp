import type { Instrumentation } from "next";

// Every error the server meets (a page that failed to load, a save that
// crashed) is written into the error log, so the System Admin can see that
// something went wrong and when, without anyone having to report it.
export const onRequestError: Instrumentation.onRequestError = async (error, request) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const digest =
    typeof error === "object" && error !== null && "digest" in error
      ? String((error as { digest?: unknown }).digest)
      : null;
  // Being sent to another page, or a page that does not exist, is no error.
  if (digest && /^NEXT_(REDIRECT|NOT_FOUND|HTTP_ERROR_FALLBACK)/.test(digest)) return;
  // (Only the question that failed is kept, not the values that were in it:
  // those can be names, phone numbers or scrambled passwords.)
  const said = (error instanceof Error ? error.message : String(error)).replace(
    /\s*params:[\s\S]*$/,
    "",
  );
  console.error(`Server error on ${request.method} ${request.path}:`, error);
  try {
    const { logError } = await import("@/lib/error-log");
    // A failed query only says which question failed. Why it failed (the
    // connection dropped, the database timed out, a rule was broken…) is
    // inside it, and goes in front so it can be read at a glance.
    const { cancelled, causeOf, connectionLost } = await import("@/db");
    const cause =
      said.startsWith("Failed query") || connectionLost(error) ? causeOf(error) : null;
    const why = connectionLost(error)
      ? "The connection to the database was lost"
      : cancelled(error)
        ? "The database stopped answering a question part-way"
        : "The database refused it";
    const message = cause ? `${why} (${cause.code}: ${cause.message.slice(0, 200)}) · ${said}` : said;
    await logError({ path: `${request.method} ${request.path}`, message, digest });
  } catch (err) {
    // The database itself may be what is failing; the line above is on the
    // hosting platform's own log either way.
    console.error("Could not write to the error log:", err);
  }
};
