#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is required}"

job_id="$(psql "$DATABASE_URL" -X -q -A -t -v ON_ERROR_STOP=1 -c "
  insert into public.page_media_cleanup_jobs
    (page_id, storage_path, requested_by, status, attempts, next_attempt_at)
  values (
    gen_random_uuid(),
    'concurrency-test/' || gen_random_uuid()::text,
    gen_random_uuid(),
    'pending',
    0,
    now()
  )
  returning id;
" | tr -d '[:space:]')"

tmp_dir="$(mktemp -d)"
cleanup() {
  psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -c     "delete from public.page_media_cleanup_jobs where id = '$job_id';" >/dev/null
  rm -rf "$tmp_dir"
}
trap cleanup EXIT

claim_sql="update public.page_media_cleanup_jobs
set status = 'processing', claimed_at = now(), claim_token = gen_random_uuid(), attempts = attempts + 1
where id = '$job_id' and status = 'pending'
returning claim_token;"

# Session A takes the row lock and holds it briefly. Session B then races
# for the same pending row and must re-check the predicate after A commits.
psql "$DATABASE_URL" -X -q -A -t -v ON_ERROR_STOP=1   -c "begin; $claim_sql select pg_sleep(2); commit;" >"$tmp_dir/a.out" &
pid_a=$!
sleep 0.2
psql "$DATABASE_URL" -X -q -A -t -v ON_ERROR_STOP=1   -c "$claim_sql" >"$tmp_dir/b.out" &
pid_b=$!

wait "$pid_a"
wait "$pid_b"

wins="$(grep -Eho '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' "$tmp_dir"/{a,b}.out | wc -l | tr -d ' ')"
if [[ "$wins" != "1" ]]; then
  echo "Expected exactly one concurrent claim winner; got $wins"
  cat "$tmp_dir/a.out" "$tmp_dir/b.out"
  exit 1
fi

echo "Concurrent claim test passed: exactly one worker acquired the job."
