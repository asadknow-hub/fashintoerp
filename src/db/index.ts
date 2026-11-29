import "server-only";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
import { databaseSsl, databaseUrl } from "./url";

const globalForDb = globalThis as unknown as {
  pg?: ReturnType<typeof postgres>;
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

let instance: ReturnType<typeof create> | undefined;

// Connect on first use so the app can build without a database.
export const db = new Proxy({} as ReturnType<typeof create>, {
  get(_target, prop) {
    instance ??= create();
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

// Drops every connection this copy of the app holds, so the next question
// opens new ones. Questions still being answered get a few seconds.
function reconnect() {
  const old = globalForDb.pg;
  globalForDb.pg = undefined;
  instance = undefined;
  if (old) void old.end({ timeout: 5 }).catch(() => {});
}

// For questions that only read, and so can safely be asked twice: if the
// connection turns out to be lost, reconnect and ask once more before
// giving up. Used for what every page and every save asks first (who is
// signed in, the settings), so a stale connection is found and replaced
// there, before anything else is asked.
export async function readAgain<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!connectionLost(error)) throw error;
    console.warn("Database connection lost; reconnecting and asking again:", causeOf(error)?.code);
    reconnect();
    return await read();
  }
}

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export { schema };
