-- Speed. PostgreSQL can "compile" a big question before answering it (JIT).
-- For the questions this system asks, the compiling takes far longer than
-- the answer: with a year of orders, a report that is answered in 0.02 s
-- took 1.3 s with it. So it is switched off for this database.
--
-- It is a setting of the database, not of its data. Where the database's
-- host does not let us change it, nothing happens: the update goes on, and
-- everything works as before.
DO $$
BEGIN
  EXECUTE format('ALTER DATABASE %I SET jit = off', current_database());
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'jit stays as it is: %', SQLERRM;
END
$$;
