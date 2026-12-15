# Getting everything back from a safety copy

For the day the database is lost, spoiled, or has to move. The tool is
`scripts/restore.ts`; `tests/restore-check.js` proves it on every test run.

## What you need

- **A safety copy.** Either the file from **Settings → Download backup**
  (`erp-backup-….json`), or one of the automatic copies in the file storage
  under `backups/` (`….json.gz.enc`). An automatic copy is locked: it also
  needs the file storage's token (`BLOB_READ_WRITE_TOKEN`).
- **A new, empty database** (a new Supabase project, say) and its address.

## The steps

    # 1. Give the new database its tables
    DATABASE_URL=<the new database> npm run db:migrate

    # 2. Load the copy
    DATABASE_URL=<the new database> npm run db:restore -- erp-backup-2026-12-15.json

    #    (an automatic copy)
    DATABASE_URL=<the new database> BLOB_READ_WRITE_TOKEN=<token> npm run db:restore -- copy.json.gz.enc

Then point the app at the new database (`DATABASE_URL` in Vercel) and
publish it again. Sign in with the temporary password the tool showed.

## What it does and does not do

- It only loads into a database with **no data**. Pointed at one that has
  data (the live one, by mistake) it stops and changes nothing.
- It is all or nothing: every table is counted against the copy before
  anything is kept.
- Every row comes back with its own id, number and dates. Order numbers and
  the like count on from the highest.
- **Passwords are not in a copy.** The System Admin and the Owners get one
  temporary password, shown once at the end; they change it in Settings and
  give everyone else a new password on the Staff page.
- **Photos and videos are not in a copy.** They stay in the file storage;
  the rows that point at them come back.
- Left out on purpose, so empty afterwards: who is signed in, wrong sign-in
  tries, the Problems list, where riders are right now.
- Whatever was done after the copy was taken is not in it.
- A copy from an older version loads into today's tables: what was added
  since starts at its usual value.
