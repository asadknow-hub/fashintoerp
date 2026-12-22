# Tests

Two suites that drive the real screens in a browser, on a fresh local
database. Run them before every change goes live.

    tests/run.sh            # build, start, run everything
    tests/run.sh nobuild    # the same without building again

- `e2e.js` — the whole system, start to finish (about 570 checks).
- `e2e-items.js` — returns and exchanges item by item, staff duties and
  performance. It runs after `e2e.js`, on the data that leaves behind
  (about 90 checks). Run a second time on the same data, two of its checks
  fail; that is expected.
- `e2e-team.js` — Customer Support (Staff by another name) and the
  Timetable. It runs after those, on the same data.
- `e2e-payouts.js` — Payouts (Accounts): closing a payout, the marketing
  total, stock used, refunds, undo and the locks. It runs last, brings its
  own made-up orders, statements and rider cash, and takes them out again.
- `e2e-money.js` — money counted once: one total for ads, payouts matched to
  the salaries and stock bills they paid, salaries by month, the owners' own
  money, and cash a rider did not collect. It brings its own made-up data and
  takes it out again.
- `e2e-money-riders.js` — cash a rider did not collect, all the way: the refund
  of a returned order, a wrong answer taken back, and what counts as received.
- `e2e-tickets.js` — Tickets (stock problems, complaints, requests,
  queries): making one, the duplicate warning, notes, photos, done and off
  hold, who can. It brings its own made-up orders and takes them out again.
- `e2e-ridenow.js` — RideNow's own files: its settlement statement (an
  Excel sheet) on Delivery Receipts, and its export of every shipment (a
  CSV file) for "Update from File". It brings its own
  made-up company and orders and takes them out again.
- `e2e-prints.js` — products whose customers choose a print: the switch, the
  list of prints, and the print on an order from typing it in to packing it.
  It leaves two orders with prints behind, for the safety copy. (What the
  online store is given is in `e2e-shopify.js`.) At its end: a product
  prepared with its photos, which an update adds once
  (`scripts/add-prepared.ts`).
- `sample-ridenow-statement.xlsx`, `sample-ridenow-statement-bad.xlsx`,
  `sample-ridenow-shipments.csv` — made-up RideNow files, laid out like
  the real ones (`make-ridenow-samples.py` builds them). Never put a real
  one here: it holds customers' names and numbers.
- `restore-check.js` — the way back from a safety copy
  (`scripts/restore.ts`). It takes a real copy, locks it like the nightly
  ones, loads it into a second database and sets every row of every table
  against the first; then it starts the system on that second database and
  signs in with the temporary password. It runs last and removes the second
  database and the copy.
- `report-checks.js` — every tab of the Reports page, set against figures
  counted straight from the database. Both suites call it, each on the data
  it has at that point.
- `sample-statement.pdf` — a made-up delivery company statement, laid out
  like a real one. Every name, phone number and bank detail in it is
  invented (`make-sample-statement.py` shows how it was built). Never put a
  real statement here: it holds customers' names and numbers.
- `sample-statement-2.pdf` — a second made-up statement with the lines the
  money checks look for: an order billed again, a tracking number billed
  again, the same order twice, a charge above the agreed one. It is built
  from `sample-statement-2.json` by `make-statement.py`
  (`python3 tests/make-statement.py tests/sample-statement-2.json tests/sample-statement-2.pdf`),
  which makes any such statement from a short description.

Each suite ends with how many checks passed; only failures are listed.

## What the machine needs

- Postgres with a user `erp` (password `erp`) and pgbouncer listening on
  port 6432 (transaction pooling, as in production).
- Playwright with Chromium (`require("playwright")`).
- `psql` on the path: the tests read and prepare data with it.
- A `.env.local` with `DATABASE_URL`, `META_VERIFY_TOKEN`,
  `META_APP_SECRET=local-app-secret` and `MEDIA_LOCAL_DIR` (a folder for
  uploaded files, so nothing goes to the real file storage).

Before the suites: `npx tsc --noEmit` and `npx eslint src`.
