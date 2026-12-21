import { assertEquals, assertRejects, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { createTurnCredential, fetchMeteredIceServers, hmacSha1Base64, parseIceUrls } from "./turn-credentials.ts";
import { readCallId, verifyFaceHubAccessToken } from "./index.ts";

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

Deno.test("TURN endpoint identity comes from a verified Supabase access token", async () => {
  let receivedToken = "";
  const admin = {
    auth: {
      getUser: async (token: string) => {
        receivedToken = token;
        return { data: { user: { id: "profile-a", is_anonymous: false } }, error: null };
      },
    },
  };
  const identity = await verifyFaceHubAccessToken(admin, "valid-supabase-access-token");
  assertEquals(receivedToken, "valid-supabase-access-token");
  assertEquals(identity, { userId: "profile-a" });
});

Deno.test("TURN endpoint rejects invalid, missing, and anonymous Supabase sessions", async () => {
  const invalidAdmin = { auth: { getUser: async () => ({ data: { user: null }, error: new Error("invalid") }) } };
  const anonymousAdmin = { auth: { getUser: async () => ({ data: { user: { id: "anon-id", is_anonymous: true } }, error: null }) } };
  const malformedAdmin = { auth: { getUser: async () => ({ data: { user: {} }, error: null }) } };
  await assertRejects(() => verifyFaceHubAccessToken(invalidAdmin, "invalid"));
  await assertRejects(() => verifyFaceHubAccessToken(anonymousAdmin, "anonymous"));
  await assertRejects(() => verifyFaceHubAccessToken(malformedAdmin, "malformed"));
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
