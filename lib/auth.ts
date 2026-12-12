import { NextRequest } from "next/server";
import crypto from "crypto";
import { prisma } from "./prisma";

export const ADMIN_COOKIE_NAME = "payhub_admin_token";

/**
 * Constant-time string comparison to prevent timing side-channel attacks.
 */
export function safeCompareStrings(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Returns the configured master admin key from env (with fallback to webhook secret).
 */
export function getAdminKey(): string {
  return (
    process.env.PAYHUB_ADMIN_KEY?.trim() ||
    process.env.PAY_HUB_WEBHOOK_SECRET?.trim() ||
    ""
  );
}

/**
 * Returns the shared Pay-Hub server-to-server API / Webhook secret.
 */
export function getSharedPayHubSecret(): string {
  return (
    process.env.PAY_HUB_API_KEY?.trim() ||
    process.env.PAY_HUB_WEBHOOK_SECRET?.trim() ||
    ""
  );
}

/**
 * Creates a deterministic SHA-256 hash of the admin key to serve as session token.
 */
export function getAdminSessionToken(): string {
  const masterKey = getAdminKey();
  if (!masterKey) return "";
  return crypto.createHash("sha256").update(`payhub_admin_${masterKey}`).digest("hex");
}

/**
 * Validates admin authentication from NextRequest.
 * Supports:
 * 1. Authorization header (Bearer <PAYHUB_ADMIN_KEY> or Bearer <PAY_HUB_WEBHOOK_SECRET>)
 * 2. x-admin-key header
 * 3. Cookie (payhub_admin_token)
 */
export function verifyAdminAuth(req: NextRequest): boolean {
  const masterKey = getAdminKey();
  if (!masterKey) {
    console.error("[Auth] No PAYHUB_ADMIN_KEY or PAY_HUB_WEBHOOK_SECRET configured.");
    return false;
  }

  const validSessionToken = getAdminSessionToken();

  // 1. Check Authorization: Bearer <key or sessionToken>
  const authHeader = req.headers.get("authorization");
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.replace("Bearer ", "").trim();
    if (
      safeCompareStrings(token, masterKey) ||
      safeCompareStrings(token, process.env.PAY_HUB_WEBHOOK_SECRET?.trim()) ||
      (validSessionToken && safeCompareStrings(token, validSessionToken))
    ) {
      return true;
    }
  }

  // 2. Check x-admin-key header
  const xAdminKey = req.headers.get("x-admin-key");
  if (
    xAdminKey &&
    (safeCompareStrings(xAdminKey.trim(), masterKey) ||
      (validSessionToken && safeCompareStrings(xAdminKey.trim(), validSessionToken)))
  ) {
    return true;
  }

  // 3. Check Admin session cookie
  const cookie = req.cookies.get(ADMIN_COOKIE_NAME);
  if (cookie?.value) {
    if (safeCompareStrings(cookie.value, validSessionToken)) {
      return true;
    }
  }

  return false;
}

/**
 * Extracts an API key from server-to-server requests.
 * Supports:
 * - Authorization: Bearer <API_KEY>
 * - X-PayHub-Api-Key: <API_KEY>
 * - X-API-Key: <API_KEY>
 */
export function extractRequestApiKey(req: NextRequest): string | null {
  const authHeader = req.headers.get("authorization");
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }

  const payhubHeader =
    req.headers.get("x-payhub-api-key") ||
    req.headers.get("x-api-key") ||
    req.headers.get("x-admin-key");
  if (payhubHeader && payhubHeader.trim()) {
    return payhubHeader.trim();
  }

  return null;
}

/**
 * Validates server-to-server Satellite API authentication (e.g. bittonik.com backend).
 * Accepts:
 * 1. PAY_HUB_API_KEY (if configured)
 * 2. PAY_HUB_WEBHOOK_SECRET (shared ecosystem secret)
 * 3. PAYHUB_ADMIN_KEY
 * 4. Dedicated Satellite.secretKey stored in PostgreSQL
 */
export async function verifySatelliteApiAuth(
  req: NextRequest,
  sourceSite?: string | null
): Promise<{ authorized: boolean; satelliteCode?: string }> {
  if (verifyAdminAuth(req)) {
    return { authorized: true, satelliteCode: sourceSite?.toUpperCase().trim() };
  }

  const providedKey = extractRequestApiKey(req);
  if (!providedKey) {
    return { authorized: false };
  }

  const candidates = [
    process.env.PAY_HUB_API_KEY?.trim(),
    process.env.PAY_HUB_WEBHOOK_SECRET?.trim(),
    process.env.PAYHUB_ADMIN_KEY?.trim(),
  ].filter(Boolean) as string[];

  for (const candidate of candidates) {
    if (safeCompareStrings(providedKey, candidate)) {
      return { authorized: true, satelliteCode: sourceSite?.toUpperCase().trim() };
    }
  }

  // Check per-satellite secretKey in DB
  try {
    if (sourceSite) {
      const cleanSite = sourceSite.toUpperCase().trim();
      const sat = await prisma.satellite.findUnique({ where: { code: cleanSite } });
      if (sat && sat.isActive && sat.secretKey && safeCompareStrings(providedKey, sat.secretKey.trim())) {
        return { authorized: true, satelliteCode: sat.code };
      }
    } else {
      const activeSats = await prisma.satellite.findMany({
        where: { isActive: true, secretKey: { not: null } },
        select: { code: true, secretKey: true },
      });
      for (const sat of activeSats) {
        if (sat.secretKey && safeCompareStrings(providedKey, sat.secretKey.trim())) {
          return { authorized: true, satelliteCode: sat.code };
        }
      }
    }
  } catch (err) {
    console.warn("[Auth] Failed to check Satellite.secretKey in DB:", err);
  }

  return { authorized: false };
}
