export function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export async function hmacSha1Base64(message: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return encodeBase64(new Uint8Array(signature));
}

export async function createTurnCredential(userId: string, secret: string, expiresAt: number) {
  if (!userId || !Number.isSafeInteger(expiresAt) || expiresAt <= 0) {
    throw new Error("Invalid TURN credential identity or expiry");
  }
  const username = `${expiresAt}:${userId}`;
  return { username, credential: await hmacSha1Base64(username, secret) };
}

function validIceUrl(value: string): boolean {
  const match = /^(stun|stuns|turn|turns):([^/?#\\s]+)(?:\\?transport=(udp|tcp))?$/i.exec(value);
  if (!match) return false;
  const scheme = match[1].toLowerCase();
  const authority = match[2];
  const transport = match[3];
  if ((scheme === "stun" || scheme === "stuns") && transport) return false;
  if (authority.includes("@")) return false;

  let hostname: string;
  let port: string | undefined;
  if (authority.startsWith("[")) {
    const ipv6 = /^\\[([0-9a-f:.]+)\\](?::(\\d+))?$/i.exec(authority);
    if (!ipv6) return false;
    hostname = ipv6[1];
    port = ipv6[2];
  } else {
    const host = /^([a-z0-9.-]+)(?::(\\d+))?$/i.exec(authority);
    if (!host) return false;
    hostname = host[1];
    port = host[2];
    if (hostname.length > 253 || hostname.startsWith(".") || hostname.endsWith(".") ||
        hostname.split(".").some(label => !label || label.length > 63 ||
          !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label))) return false;
  }
  if (port && (Number(port) < 1 || Number(port) > 65535)) return false;
  return hostname.length > 0;
}

export function parseIceUrls(raw: string, label: string): string[] {
  const urls = raw.split(",").map(value => value.trim()).filter(Boolean);
  if (!urls.length || urls.some(url => !validIceUrl(url))) {
    throw new Error(`Invalid ${label} configuration`);
  }
  return urls;
}
