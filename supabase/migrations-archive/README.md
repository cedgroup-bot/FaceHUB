# Archived exact-duplicate migration sources

These SQL files are byte-for-byte duplicates of migration files retained in
`supabase/migrations/` under the exact versions recorded in the production
migration ledger. They are kept here for provenance and are intentionally
outside the active Supabase CLI migration directory.

Do not move these files back into `supabase/migrations/`: doing so would make
a fresh local reset execute the same non-idempotent DDL twice (the first
confirmed failure was the duplicate `profiles_insert_self` policy).

Only exact SHA-identical copies whose canonical version is present in the
read-only production migration ledger were moved. No production database
operation was performed.
