import { assertEquals, assertRejects, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { createTurnCredential, fetchMeteredIceServers, hmacSha1Base64, parseIceUrls } from "./turn-credentials.ts";
import { authorizeDirectCall, FIREBASE_PROJECT_ID, readCallId, verifyFaceHUBIdentity } from "./index.ts";

Deno.test("TURN Firebase verifier is bound to the FaceHUB Android Firebase project", () => {
  assertEquals(FIREBASE_PROJECT_ID, "facehub-f81c3");
});

Deno.test("HMAC-SHA1 matches RFC 2202 test case 1", async () => {
  const secret = String.fromCharCode(...Array(20).fill(0x0b));
  assertEquals(await hmacSha1Base64("Hi There", secret), "thcxhlUFcmTii8C2+zeMjvFGvgA=");
});

Deno.test("TURN username binds expiry to authenticated user ID", async () => {
  const result = await createTurnCredential("user-123", "a".repeat(32), 1900000000);
  assertEquals(result.username, "1900000000:user-123");
  assertEquals(result.credential, await hmacSha1Base64(result.username, "a".repeat(32)));
});

Deno.test("TURN credential rejects invalid identity and expiry", async () => {
  await assertRejects(() => createTurnCredential("", "secret", 1));
  await assertRejects(() => createTurnCredential("user", "secret", 0));
});

Deno.test("accepts UDP, TCP, TLS and IPv6 TURN endpoints", () => {
  assertEquals(parseIceUrls(
    "turn:relay.example.com:3478?transport=udp,turn:relay.example.com:3478?transport=tcp,turns:relay.example.com:5349?transport=tcp,turn:[2001:db8::1]:3478?transport=udp",
    "TURN_URLS",
  ).length, 4);
});

Deno.test("rejects unsafe or malformed ICE endpoints", () => {
  for (const value of [
    "https://relay.example.com",
    "turn:user:pass@relay.example.com:3478",
    "turn:relay.example.com:99999",
    "turn:relay.example.com/path",
    "stun:relay.example.com?transport=udp",
    "turn:relay.example.com?transport=icmp",
  ]) {
    assertThrows(() => parseIceUrls(value, "TURN_URLS"));
  }
});

Deno.test("Metered fetch returns the full validated ICE server array", async () => {
  let requestedUrl = "";
  const result = await fetchMeteredIceServers("facehub.metered.live", "credential-key", async (input) => {
    requestedUrl = String(input);
    return new Response(JSON.stringify([
      { urls: "stun:global.relay.metered.ca:80" },
      { urls: "turn:global.relay.metered.ca:80", username: "metered-user", credential: "metered-pass" },
      { urls: "turns:global.relay.metered.ca:443?transport=tcp", username: "metered-user", credential: "metered-pass" },
    ]), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  const url = new URL(requestedUrl);
  assertEquals(url.hostname, "facehub.metered.live");
  assertEquals(url.pathname, "/api/v1/turn/credentials");
  assertEquals(url.searchParams.get("apiKey"), "credential-key");
  assertEquals(result.length, 3);
  assertEquals(result[2].urls, "turns:global.relay.metered.ca:443?transport=tcp");
});

Deno.test("Metered fetch rejects invalid domains and unsuccessful API responses", async () => {
  await assertRejects(() => fetchMeteredIceServers("attacker.example", "key", async () => new Response("[]")));
  await assertRejects(() => fetchMeteredIceServers("facehub.metered.live", "key", async () => new Response("{}", { status: 401 })));
});

Deno.test("Metered fetch rejects responses without authenticated TURN relay credentials", async () => {
  await assertRejects(() => fetchMeteredIceServers("facehub.metered.live", "key", async () =>
    new Response(JSON.stringify([{ urls: "turn:global.relay.metered.ca:80" }]), { status: 200 })));
});

Deno.test("TURN endpoint accepts camelCase and snake_case call IDs", () => {
  const id = "123e4567-e89b-42d3-a456-426614174000";
  assertEquals(readCallId({ callId: id }), id);
  assertEquals(readCallId({ call_id: id }), id);
  assertEquals(readCallId({ callId: id, call_id: id }), id);
});

Deno.test("TURN endpoint rejects conflicting or malformed call IDs", () => {
  const id = "123e4567-e89b-42d3-a456-426614174000";
  assertEquals(readCallId({ callId: id, call_id: "123e4567-e89b-42d3-a456-426614174001" }), null);
  assertEquals(readCallId({ callId: "not-a-uuid" }), null);
  assertEquals(readCallId([]), null);
  assertEquals(readCallId(null), null);
});

Deno.test("TURN endpoint accepts the active Supabase Auth access token used by FaceHUB", async () => {
  let receivedToken = "";
  const admin = {
    auth: {
      getUser: async (token: string) => {
        receivedToken = token;
        return { data: { user: { id: "facehub-user-123" } }, error: null };
      },
    },
  };
  const identity = await verifyFaceHUBIdentity(admin, "supabase-access-token");
  assertEquals(receivedToken, "supabase-access-token");
  assertEquals(identity, { uid: "facehub-user-123", provider: "supabase" });
});

Deno.test("TURN endpoint rejects invalid Supabase and Firebase bearer tokens", async () => {
  const admin = {
    auth: {
      getUser: async () => ({ data: { user: null }, error: new Error("Invalid token") }),
    },
  };
  await assertRejects(() => verifyFaceHUBIdentity(admin, "not-a-valid-token"));
});


function turnAuthorizationAdmin(rows: Record<string, unknown>) {
  return {
    from(table: string) {
      let selected = "";
      let filters: Record<string, unknown> = {};
      const query = {
        select(columns: string) { selected = columns; return query; },
        eq(column: string, value: unknown) { filters[column] = value; return query; },
        async maybeSingle() {
          const key = table === "profiles"
            ? (filters.firebase_uid ? "firebaseProfile" : "supabaseProfile")
            : table === "call_sessions" ? "call" : "conversation";
          return { data: rows[key] ?? null, error: null };
        },
        then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
          const value = Promise.resolve({
            data: rows.members ?? [],
            error: null,
          });
          return value.then(resolve, reject);
        },
      };
      return query;
    },
  };
}

Deno.test("TURN authorization maps Supabase and Firebase identities to the same FaceHUB profile", async () => {
  const callId = "123e4567-e89b-42d3-a456-426614174000";
  const rows = {
    supabaseProfile: { id: "profile-a" },
    firebaseProfile: { id: "profile-a" },
    call: {
      id: callId, conversation_id: "conversation-a",
      caller_id: "profile-a", callee_id: "profile-b", status: "accepted",
    },
    conversation: { id: "conversation-a", kind: "direct" },
    members: [{ user_id: "profile-a" }, { user_id: "profile-b" }],
  };
  const admin = turnAuthorizationAdmin(rows);
  const supabaseResult = await authorizeDirectCall(admin, "profile-a", callId, "supabase");
  const firebaseResult = await authorizeDirectCall(admin, "firebase-uid-a", callId, "firebase");
  assertEquals(supabaseResult.ok, true);
  assertEquals(firebaseResult.ok, true);
  if (supabaseResult.ok && firebaseResult.ok) {
    assertEquals(supabaseResult.profileId, firebaseResult.profileId);
    assertEquals(supabaseResult.otherId, "profile-b");
  }
});

Deno.test("TURN authorization rejects nonparticipants and changed direct membership", async () => {
  const callId = "123e4567-e89b-42d3-a456-426614174000";
  const base = {
    supabaseProfile: { id: "profile-outsider" },
    call: {
      id: callId, conversation_id: "conversation-a",
      caller_id: "profile-a", callee_id: "profile-b", status: "accepted",
    },
    conversation: { id: "conversation-a", kind: "direct" },
    members: [{ user_id: "profile-a" }, { user_id: "profile-b" }],
  };
  const outsider = await authorizeDirectCall(turnAuthorizationAdmin(base), "profile-outsider", callId, "supabase");
  assertEquals(outsider.ok, false);

  const extraMember = await authorizeDirectCall(turnAuthorizationAdmin({
    ...base,
    supabaseProfile: { id: "profile-a" },
    members: [
      { user_id: "profile-a" }, { user_id: "profile-b" }, { user_id: "profile-c" },
    ],
  }), "profile-a", callId, "supabase");
  assertEquals(extraMember.ok, false);
});

Deno.test("TURN authorization rejects ended calls and non-direct conversations", async () => {
  const callId = "123e4567-e89b-42d3-a456-426614174000";
  const base = {
    supabaseProfile: { id: "profile-a" },
    call: {
      id: callId, conversation_id: "conversation-a",
      caller_id: "profile-a", callee_id: "profile-b", status: "ended",
    },
    conversation: { id: "conversation-a", kind: "direct" },
    members: [{ user_id: "profile-a" }, { user_id: "profile-b" }],
  };
  const ended = await authorizeDirectCall(turnAuthorizationAdmin(base), "profile-a", callId, "supabase");
  assertEquals(ended.ok, false);
  const group = await authorizeDirectCall(turnAuthorizationAdmin({
    ...base,
    call: { ...base.call, status: "accepted" },
    conversation: { id: "conversation-a", kind: "group" },
  }), "profile-a", callId, "supabase");
  assertEquals(group.ok, false);
});
