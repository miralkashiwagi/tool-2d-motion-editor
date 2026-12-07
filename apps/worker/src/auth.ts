import type { Env } from "./storage";

interface SubtleWithTimingSafeEqual {
  timingSafeEqual?: (a: ArrayBuffer | ArrayBufferView, b: ArrayBuffer | ArrayBufferView) => boolean;
}

async function sha256Digest(value: string): Promise<ArrayBuffer> {
  const encoded = new TextEncoder().encode(value);
  return crypto.subtle.digest("SHA-256", encoded);
}

function timingSafeEqualBuffers(a: ArrayBuffer, b: ArrayBuffer): boolean {
  const subtle = crypto.subtle as unknown as SubtleWithTimingSafeEqual;
  if (typeof subtle.timingSafeEqual === "function") {
    return a.byteLength === b.byteLength && subtle.timingSafeEqual(a, b);
  }
  const bytesA = new Uint8Array(a);
  const bytesB = new Uint8Array(b);
  let diff = bytesA.byteLength ^ bytesB.byteLength;
  const len = Math.min(bytesA.byteLength, bytesB.byteLength);
  for (let i = 0; i < len; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

async function tokensMatch(provided: string, expected: string): Promise<boolean> {
  const [digestA, digestB] = await Promise.all([
    sha256Digest(provided),
    sha256Digest(expected),
  ]);
  return timingSafeEqualBuffers(digestA, digestB);
}

function unauthorizedResponse(corsHeaders: HeadersInit): Response {
  return new Response(JSON.stringify({ error: "Unauthorized" }), {
    status: 401,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      "WWW-Authenticate": "Bearer",
    },
  });
}

function misconfiguredResponse(corsHeaders: HeadersInit): Response {
  return new Response(
    JSON.stringify({
      error: "Server misconfigured: API_AUTH_TOKEN secret is not set.",
    }),
    {
      status: 503,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json",
      },
    },
  );
}

/**
 * Validate single-user Bearer authentication for protected Worker routes.
 * Returns null when the request is allowed, or an HTTP error Response when rejected.
 */
export async function authorizeRequest(
  request: Request,
  env: Env,
  corsHeaders: HeadersInit,
  options?: { allowQueryToken?: boolean },
): Promise<Response | null> {
  const expectedToken = env.API_AUTH_TOKEN?.trim();

  if (expectedToken) {
    const authHeader = request.headers.get("Authorization") ?? "";
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    let providedToken = match?.[1]?.trim();

    if (!providedToken && options?.allowQueryToken) {
      const url = new URL(request.url);
      providedToken = url.searchParams.get("token")?.trim() || undefined;
    }

    if (!providedToken) {
      return unauthorizedResponse(corsHeaders);
    }
    const ok = await tokensMatch(providedToken, expectedToken);
    return ok ? null : unauthorizedResponse(corsHeaders);
  }

  if (env.REQUIRE_AUTH === "true" && env.ALLOW_UNAUTHENTICATED !== "true") {
    return misconfiguredResponse(corsHeaders);
  }

  return null;
}
