import { createClient } from "https://esm.sh/@supabase/supabase-js@2.120.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const authorization = request.headers.get("Authorization") || "";
  const token = authorization.replace(/^Bearer\s+/i, "");
  if (!token || token === authorization) return jsonResponse({ error: "Authentication required" }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: "Cleanup worker is not configured" }, 500);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: authData, error: authError } = await admin.auth.getUser(token);
  const user = authData?.user;
  if (authError || !user) return jsonResponse({ error: "Invalid session" }, 401);

  // Recover claims abandoned by a crashed invocation after five minutes.
  const staleBefore = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const { error: exhaustedRecoveryError } = await admin
    .from("page_media_cleanup_jobs")
    .update({
      status: "dead",
      claimed_at: null,
      claim_token: null,
      last_error: "Worker claim expired after the maximum number of attempts",
    })
    .eq("requested_by", user.id)
    .eq("status", "processing")
    .gte("attempts", 5)
    .lt("claimed_at", staleBefore);
  if (exhaustedRecoveryError) return jsonResponse({ error: "Could not close exhausted cleanup jobs" }, 500);

  const { error: recoveryError } = await admin
    .from("page_media_cleanup_jobs")
    .update({ status: "pending", claimed_at: null, claim_token: null, next_attempt_at: new Date().toISOString() })
    .eq("requested_by", user.id)
    .eq("status", "processing")
    .lt("attempts", 5)
    .lt("claimed_at", staleBefore);
  if (recoveryError) return jsonResponse({ error: "Could not recover pending cleanup jobs" }, 500);

  const { data: jobs, error: listError } = await admin
    .from("page_media_cleanup_jobs")
    .select("id, storage_path, attempts")
    .eq("requested_by", user.id)
    .eq("status", "pending")
    .lte("next_attempt_at", new Date().toISOString())
    .lt("attempts", 5)
    .order("next_attempt_at", { ascending: true })
    .limit(10);
  if (listError) return jsonResponse({ error: "Could not load cleanup jobs" }, 500);

  let completed = 0;
  let failed = 0;
  let bookkeepingFailures = 0;

  for (const job of jobs || []) {
    const claimedAt = new Date().toISOString();
    const claimToken = crypto.randomUUID();
    const { data: claimed, error: claimError } = await admin
      .from("page_media_cleanup_jobs")
      .update({
        status: "processing",
        claimed_at: claimedAt,
        claim_token: claimToken,
        attempts: Number(job.attempts || 0) + 1,
      })
      .eq("id", job.id)
      .eq("requested_by", user.id)
      .eq("status", "pending")
      .select("id, storage_path")
      .maybeSingle();

    if (claimError || !claimed) continue;

    const { error: removeError } = await admin.storage
      .from("facehub-media")
      .remove([claimed.storage_path]);

    if (removeError) {
      const attempts = Number(job.attempts || 0) + 1;
      const exhausted = attempts >= 5;
      const delaySeconds = Math.min(3600, 30 * (2 ** Math.max(0, attempts - 1)));
      const { data: retryJob, error: retryStateError } = await admin
        .from("page_media_cleanup_jobs")
        .update({
          status: exhausted ? "dead" : "pending",
          claimed_at: null,
          claim_token: null,
          next_attempt_at: new Date(Date.now() + delaySeconds * 1000).toISOString(),
          last_error: String(removeError.message || "Storage deletion failed").slice(0, 1000),
        })
        .eq("id", claimed.id)
        .eq("requested_by", user.id)
        .eq("status", "processing")
        .eq("claim_token", claimToken)
        .select("id")
        .maybeSingle();
      if (retryStateError) {
        // Leave the claim intact; stale-claim recovery will safely retry it.
        bookkeepingFailures += 1;
      } else if (retryJob) {
        failed += 1;
      }
      continue;
    }

    const { data: completedJob, error: completeError } = await admin
      .from("page_media_cleanup_jobs")
      .update({
        status: "complete",
        claimed_at: null,
        claim_token: null,
        completed_at: new Date().toISOString(),
        last_error: null,
      })
      .eq("id", claimed.id)
      .eq("requested_by", user.id)
      .eq("status", "processing")
      .eq("claim_token", claimToken)
      .select("id")
      .maybeSingle();

    if (completeError) {
      // The storage removal is idempotent; stale-claim recovery can safely retry this row.
      failed += 1;
      bookkeepingFailures += 1;
    } else if (completedJob) {
      // A newer worker may have reclaimed this row; a stale worker must not
      // overwrite its state or report its work as completed.
      completed += 1;
    }
  }

  const { count: remaining, error: remainingError } = await admin
    .from("page_media_cleanup_jobs")
    .select("id", { count: "exact", head: true })
    .eq("requested_by", user.id)
    .in("status", ["pending", "processing"]);
  if (remainingError) return jsonResponse({ error: "Could not count remaining cleanup jobs" }, 500);

  const { count: dead, error: deadError } = await admin
    .from("page_media_cleanup_jobs")
    .select("id", { count: "exact", head: true })
    .eq("requested_by", user.id)
    .eq("status", "dead");
  if (deadError) return jsonResponse({ error: "Could not count exhausted cleanup jobs" }, 500);

  // Exhausted jobs are failures too: callers must not mistake a queue containing
  // permanently failed deletions for a fully successful cleanup.
  return jsonResponse({
    completed,
    failed: failed + (dead || 0),
    bookkeeping_failures: bookkeepingFailures,
    dead: dead || 0,
    checked: (jobs || []).length,
    remaining: remaining || 0,
  });
});
