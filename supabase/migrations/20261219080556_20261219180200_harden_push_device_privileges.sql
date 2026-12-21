-- push_devices is accessed only through narrowly scoped SECURITY DEFINER RPCs
-- and the server-side Edge Function. Client roles must not query or mutate it directly.
revoke all on table public.push_devices from anon, authenticated;