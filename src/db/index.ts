import "server-only";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
import { databaseSsl, databaseUrl } from "./url";

// Kept in one place for the whole running copy of the app. The app's code
// is loaded in more than one bundle, each with its own copy of this file:
// they must all use the same connections, and all let go of them together.
const globalForDb = globalThis as unknown as {
  pg?: ReturnType<typeof postgres>;
  orm?: ReturnType<typeof create>;
  // When a question was last answered (see readAgain).
  lastAnswer?: number;
};

function client() {
  // prepare:false keeps this working with pooled connections (e.g. Supabase).
  //
  // max_pipeline:1 sends one query at a time on each connection. Supabase's
  // pooler on port 6543 stops answering when several are sent together (see
  // "Connection poolers" in the postgres package's README), which left every
  // page loading forever.
  //
  // The timeouts make a database that has gone quiet show up as an error
  // within seconds instead of a page that never finishes, and unused
  // connections are handed back so sleeping copies of the app don't keep them.
  // A few connections per copy of the app are plenty: a page's queries
  // queue for a moment rather than one page taking every connection there is.
  const ssl = databaseSsl();
  globalForDb.pg ??= postgres(databaseUrl(), {
    ...(ssl && { ssl }),
    prepare: false,
    max: 5,
    max_pipeline: 1,
    idle_timeout: 20,
    connect_timeout: 15,
    queue_timeout: 20,
    query_timeout: 30,
  });
  return globalForDb.pg;
}

function create() {
  return drizzle(client(), { schema });
}

// Connect on first use so the app can build without a database. Every
// question goes to the connections in use at that moment, so after they are
// replaced nothing keeps asking on the old ones.
export const db = new Proxy({} as ReturnType<typeof create>, {
  get(_target, prop) {
    const instance = (globalForDb.orm ??= create());
    const value = Reflect.get(instance, prop);
    return typeof value === "function" ? value.bind(instance) : value;
  },
});

// What went wrong underneath a failed query: the database driver's own
// error sits inside the one the query builder throws.
export function causeOf(error: unknown): { code: string; message: string } | null {
  let at: unknown = error;
  for (let depth = 0; depth < 5 && at && typeof at === "object"; depth++) {
    const code = (at as { code?: unknown }).code;
    if (typeof code === "string" && code) {
      return { code, message: String((at as { message?: unknown }).message ?? "") };
    }
    at = (at as { cause?: unknown }).cause;
  }
  return null;
}

// The connection to the database was lost or never answered: nothing was
// wrong with the question itself, and asking again on a new connection
// works. (A copy of the app that was asleep wakes up holding connections
// the database closed long ago; the first question on one of them fails.)
const LOST = new Set([
  "CONNECTION_CLOSED",
  "CONNECTION_ENDED",
  "CONNECTION_DESTROYED",
  "CONNECT_TIMEOUT",
  "QUEUE_TIMEOUT",
  "QUERY_TIMEOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  // The database or its pooler shutting a connection down, or being full.
  "57P01",
  "57P02",
  "57P03",
  "53300",
  "08000",
  "08003",
  "08006",
]);
export const connectionLost = (error: unknown) => LOST.has(causeOf(error)?.code ?? "");

// A question the database stopped answering because it was told to cancel
// it, though nobody here asked for that. It happens when a question stuck on
// a dead connection is given up on: the "stop" sent for it can land on the
// question another request is asking at that moment. Nothing was wrong with
// that question either; asked again, it is answered.
export const cancelled = (error: unknown) => causeOf(error)?.code === "57014";

// Drops every connection this copy of the app holds, so the next question
// opens new ones. Questions still being answered get a few seconds; after
// a mere lull they get as long as a long piece of work takes (the daily
// safety copy, a big file being applied), since nothing is known to be
// wrong with their connection: only the idle ones are in doubt, and those
// close at once.
function reconnect(grace = 5) {
  const old = globalForDb.pg;
  globalForDb.pg = undefined;
  globalForDb.orm = undefined;
  if (old) void old.end({ timeout: grace }).catch(() => {});
}

// For questions that only read, and so can safely be asked twice: if the
// connection turns out to be lost, reconnect and ask once more before
// giving up. Used for what every page and every save asks first (who is
// signed in, the settings), so a stale connection is found and replaced
// there, before anything else is asked.
//
// Two more things keep a copy of the app that was asleep from stalling:
//   - connections that have not been used for a while are not trusted: they
//     are replaced before the question is asked (the database closes idle
//     ones, and a sleeping copy never hears about it);
//   - a question that should take a few thousandths of a second and has no
//     answer after a few seconds is on a dead connection: it is not waited
//     for any longer, and is asked again on a new one.
// (Time is read from the running clock of this copy of the app, not the
// time of day: a page being prepared ahead of a request may not ask what
// time it is.)
const sinceStart = () => performance.now();
const TRUSTED_FOR = 25_000;
const SLOW = 4_000;
const tooSlow = Symbol("too slow");

export async function readAgain<T>(read: () => Promise<T>): Promise<T> {
  const last = globalForDb.lastAnswer ?? 0;
  if (last !== 0 && sinceStart() - last > TRUSTED_FOR) {
    // (Marked at once, so the questions asked alongside this one don't each
    // replace the connections again.)
    globalForDb.lastAnswer = sinceStart();
    reconnect(120);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const first = read();
    // (Whatever becomes of the first try once it is no longer waited for.)
    first.catch(() => {});
    const answer = await Promise.race([
      first,
      new Promise<typeof tooSlow>((resolve) => {
        timer = setTimeout(() => resolve(tooSlow), SLOW);
      }),
    ]);
    if (answer === tooSlow) throw Object.assign(new Error("No answer from the database in time"), { code: "QUERY_TIMEOUT" });
    globalForDb.lastAnswer = sinceStart();
    return answer;
  } catch (error) {
    if (!connectionLost(error) && !cancelled(error)) throw error;
    console.warn("Database connection lost; reconnecting and asking again:", causeOf(error)?.code);
    reconnect();
    const answer = await read();
    globalForDb.lastAnswer = sinceStart();
    return answer;
  } finally {
    clearTimeout(timer);
  }
}

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export { schema };
