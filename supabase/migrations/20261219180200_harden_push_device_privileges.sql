-- Client applications must manage device registrations only through the
-- authenticated register/unregister RPCs. Direct table grants would let
-- clients read FCM tokens or exercise table-level operations that bypass RLS.
revoke all on table public.push_devices from anon, authenticated;
