-- Add the Firebase UID mapping used by the verified Firebase profile gateway.
-- A partial unique index guarantees one FaceHUB profile per Firebase identity.
alter table public.profiles
  add column if not exists firebase_uid text;

create unique index if not exists profiles_firebase_uid_uidx
  on public.profiles (firebase_uid)
  where firebase_uid is not null;
