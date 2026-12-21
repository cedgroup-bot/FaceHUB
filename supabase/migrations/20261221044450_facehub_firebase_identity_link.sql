-- Reconstructed migration equivalent from the live production schema.
-- This is NOT the original historical SQL source; the deployed object was
-- verified as a nullable firebase_uid column with a unique partial index.
-- The matching version is already recorded in production migration history.
alter table public.profiles
  add column if not exists firebase_uid text;

create unique index if not exists profiles_firebase_uid_uidx
  on public.profiles (firebase_uid)
  where firebase_uid is not null;
