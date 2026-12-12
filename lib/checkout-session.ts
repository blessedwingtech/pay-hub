import crypto from "crypto";
import { prisma } from "./prisma";
import { PaymentProvider, TransactionType } from "./types";
import { safeCompareStrings } from "./auth";

export interface CheckoutSessionRecord {
  id: string;
  sourceSite: string;
  userId: string;
  email?: string;
  fullName?: string;
  amount: number;
  currency: string;
  type: TransactionType;
  planId?: string;
  invoiceId?: string;
  description?: string;
  returnUrl: string;
  cancelUrl: string;
  webhookUrl?: string | null;
  metadata: Record<string, any>;
  allowedProviders?: PaymentProvider[];
  siteName?: string;
  accentColor?: string;
  logoText?: string;
  logoUrl?: string;
  status: "OPEN" | "PROCESSING" | "COMPLETED" | "EXPIRED";
  transactionId?: string | null;
  createdAt: string;
  expiresAt: string;
}

const SESSION_KEY_PREFIX = "checkout_session:";
const DEFAULT_TTL_SECONDS = 24 * 60 * 60; // 24 hours

// Resilient in-memory cache fallback
const memorySessions = new Map<string, CheckoutSessionRecord>();

function pruneMemoryCache() {
  if (memorySessions.size <= 500) return;
  const firstKey = memorySessions.keys().next().value;
  if (firstKey) memorySessions.delete(firstKey);
}

/**
 * Creates an immutable server-side Checkout Session stored in PostgreSQL.
 * Prevents any client-side URL tampering of amount, currency, or metadata.
 */
export async function createCheckoutSessionRecord(params: {
  sourceSite?: string;
  userId?: string;
  email?: string;
  fullName?: string;
  amount: number;
  currency?: string;
  type?: TransactionType;
  planId?: string;
  invoiceId?: string;
  description?: string;
  returnUrl: string;
  cancelUrl?: string;
  webhookUrl?: string | null;
  metadata?: Record<string, any>;
  allowedProviders?: PaymentProvider[];
  siteName?: string;
  accentColor?: string;
  logoText?: string;
  logoUrl?: string;
  expiresInSeconds?: number;
}): Promise<{ session: CheckoutSessionRecord; checkoutUrl: string }> {
  const sessionId = `cs_${crypto.randomBytes(18).toString("hex")}`;
  const now = Date.now();
  const ttl =
    params.expiresInSeconds && params.expiresInSeconds >= 60
      ? Math.min(params.expiresInSeconds, 7 * 24 * 3600)
      : DEFAULT_TTL_SECONDS;

  const cleanMetadata =
    params.metadata && typeof params.metadata === "object" && !Array.isArray(params.metadata)
      ? { ...params.metadata }
      : {};

  const resolvedUserId =
    params.userId ||
    (cleanMetadata.user_id !== undefined ? String(cleanMetadata.user_id) : undefined) ||
    (cleanMetadata.userId !== undefined ? String(cleanMetadata.userId) : undefined) ||
    "guest_user";

  const session: CheckoutSessionRecord = {
    id: sessionId,
    sourceSite: (params.sourceSite || "BITTONIK").toUpperCase().trim(),
    userId: String(resolvedUserId),
    email: params.email?.trim() || undefined,
    fullName: params.fullName?.trim() || undefined,
    amount: Number(params.amount),
    currency: (params.currency || "USD").toUpperCase().trim(),
    type: params.type || "ONE_TIME",
    planId: params.planId || undefined,
    invoiceId: params.invoiceId || undefined,
    description: params.description || undefined,
    returnUrl: params.returnUrl,
    cancelUrl: params.cancelUrl || params.returnUrl,
    webhookUrl: params.webhookUrl || null,
    metadata: cleanMetadata,
    allowedProviders: params.allowedProviders,
    siteName: params.siteName || undefined,
    accentColor: params.accentColor || undefined,
    logoText: params.logoText || undefined,
    logoUrl: params.logoUrl || undefined,
    status: "OPEN",
    transactionId: null,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttl * 1000).toISOString(),
  };

  const settingKey = `${SESSION_KEY_PREFIX}${sessionId}`;

  try {
    await prisma.systemSetting.create({
      data: {
        key: settingKey,
        value: session as any,
      },
    });
  } catch (dbErr) {
    console.error("[CheckoutSession] DB write warning, falling back to memory store:", dbErr);
  }

  pruneMemoryCache();
  memorySessions.set(sessionId, session);

  const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "https://pay.bittonik.com").replace(/\/+$/, "");
  const checkoutUrl = `${appUrl}/checkout?session_id=${encodeURIComponent(sessionId)}`;

  return { session, checkoutUrl };
}

/**
 * Retrieves a server-side Checkout Session by ID and evaluates expiration.
 */
export async function getCheckoutSessionRecord(
  sessionId: string
): Promise<CheckoutSessionRecord | null> {
  if (!sessionId || !sessionId.startsWith("cs_")) return null;
  const settingKey = `${SESSION_KEY_PREFIX}${sessionId}`;

  let session: CheckoutSessionRecord | null = null;

  try {
    const record = await prisma.systemSetting.findUnique({
      where: { key: settingKey },
    });
    if (record?.value && typeof record.value === "object") {
      session = record.value as unknown as CheckoutSessionRecord;
    }
  } catch (dbErr) {
    console.warn("[CheckoutSession] DB read warning:", dbErr);
  }

  if (!session && memorySessions.has(sessionId)) {
    session = memorySessions.get(sessionId) || null;
  }

  if (!session) return null;

  // Check if transaction linked to session was already completed
  if (session.transactionId && session.status !== "COMPLETED") {
    try {
      const tx = await prisma.transaction.findUnique({
        where: { id: session.transactionId },
        select: { status: true },
      });
      if (tx?.status === "COMPLETED") {
        session = await updateCheckoutSessionRecord(sessionId, { status: "COMPLETED" }) || session;
      }
    } catch {
      // ignore
    }
  }

  // Evaluate expiration for non-completed sessions
  if (
    session.status !== "COMPLETED" &&
    session.expiresAt &&
    Date.now() > Date.parse(session.expiresAt)
  ) {
    session = { ...session, status: "EXPIRED" };
    memorySessions.set(sessionId, session);
  }

  return session;
}

/**
 * Updates an existing Checkout Session (e.g. linking transactionId or marking COMPLETED).
 */
export async function updateCheckoutSessionRecord(
  sessionId: string,
  updates: Partial<Pick<CheckoutSessionRecord, "status" | "transactionId" | "email" | "fullName">>
): Promise<CheckoutSessionRecord | null> {
  const existing = memorySessions.get(sessionId) || (await (async () => {
    try {
      const rec = await prisma.systemSetting.findUnique({
        where: { key: `${SESSION_KEY_PREFIX}${sessionId}` },
      });
      return (rec?.value as unknown as CheckoutSessionRecord) || null;
    } catch {
      return null;
    }
  })());

  if (!existing) return null;

  const updated: CheckoutSessionRecord = {
    ...existing,
    ...updates,
  };

  try {
    await prisma.systemSetting.upsert({
      where: { key: `${SESSION_KEY_PREFIX}${sessionId}` },
      create: {
        key: `${SESSION_KEY_PREFIX}${sessionId}`,
        value: updated as any,
      },
      update: {
        value: updated as any,
      },
    });
  } catch (err) {
    console.warn("[CheckoutSession] Failed to update DB session:", err);
  }

  memorySessions.set(sessionId, updated);
  return updated;
}

/**
 * Resolves all valid HMAC signing secrets for a given satellite.
 */
async function getCandidateSecretsForSatellite(sourceSite?: string): Promise<string[]> {
  const secrets: string[] = [];
  if (process.env.PAY_HUB_WEBHOOK_SECRET?.trim()) {
    secrets.push(process.env.PAY_HUB_WEBHOOK_SECRET.trim());
  }
  if (process.env.PAY_HUB_API_KEY?.trim()) {
    secrets.push(process.env.PAY_HUB_API_KEY.trim());
  }

  if (sourceSite) {
    try {
      const sat = await prisma.satellite.findUnique({
        where: { code: sourceSite.toUpperCase().trim() },
        select: { secretKey: true, isActive: true },
      });
      if (sat?.isActive && sat.secretKey?.trim()) {
        secrets.unshift(sat.secretKey.trim());
      }
    } catch {
      // ignore
    }
  }

  return Array.from(new Set(secrets));
}

/**
 * Builds the canonical query-signing string for `/checkout?...` URLs:
 * Format without timestamp: `amount=<amount>&currency=<CURRENCY>&metadata=<metadata_json_or_empty>`
 * Format with timestamp:    `amount=<amount>&currency=<CURRENCY>&metadata=<metadata_json_or_empty>&ts=<unix_seconds>`
 */
export function buildCanonicalCheckoutQueryPayload(params: {
  amount: string | number;
  currency: string;
  metadata?: string | Record<string, any> | null;
  timestamp?: string | number | null;
}): string {
  const amountStr = String(params.amount).trim();
  const currencyStr = (params.currency || "USD").toUpperCase().trim();
  let metadataStr = "";

  if (typeof params.metadata === "string") {
    metadataStr = params.metadata;
  } else if (params.metadata && typeof params.metadata === "object") {
    metadataStr = JSON.stringify(params.metadata);
  }

  const base = `amount=${amountStr}&currency=${currencyStr}&metadata=${metadataStr}`;
  if (params.timestamp !== undefined && params.timestamp !== null && String(params.timestamp).trim() !== "") {
    return `${base}&ts=${String(params.timestamp).trim()}`;
  }
  return base;
}

/**
 * Generates an HMAC-SHA256 hex signature for query-param checkout URLs.
 */
export function signCheckoutQueryParams(
  params: {
    amount: string | number;
    currency: string;
    metadata?: string | Record<string, any> | null;
    timestamp?: string | number | null;
  },
  secret: string
): string {
  const canonical = buildCanonicalCheckoutQueryPayload(params);
  return crypto.createHmac("sha256", secret).update(canonical).digest("hex");
}

/**
 * Verifies an optional HMAC-SHA256 signature on query-param checkout requests.
 * Supports both `amount` as raw string (e.g. "25" or "25.00") and normalized 2-decimal format.
 */
export async function verifyCheckoutQuerySignature(params: {
  amount: string | number;
  rawAmount?: string | null;
  currency: string;
  metadata?: Record<string, any> | null;
  rawMetadata?: string | null;
  sourceSite?: string;
  signature?: string | null;
  timestamp?: string | number | null;
  maxAgeSeconds?: number;
}): Promise<{ valid: boolean; reason?: string }> {
  const rawSig = params.signature?.trim();
  if (!rawSig) {
    if (process.env.REQUIRE_SIGNED_QUERY_CHECKOUT?.toLowerCase() === "true") {
      return { valid: false, reason: "Signature HMAC obligatoire sur ce serveur." };
    }
    return { valid: true };
  }

  const cleanSig = rawSig.replace(/^sha256=/i, "").toLowerCase();

  // Optional anti-replay check if timestamp `ts` was provided
  if (params.timestamp !== undefined && params.timestamp !== null && String(params.timestamp).trim() !== "") {
    const tsSeconds = Number(params.timestamp);
    if (!Number.isFinite(tsSeconds)) {
      return { valid: false, reason: "Horodatage (ts) invalide." };
    }
    const maxAge = params.maxAgeSeconds || 3600; // 1 hour window for checkout page interaction
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSeconds - tsSeconds) > maxAge) {
      return { valid: false, reason: "Le lien de paiement signé a expiré." };
    }
  }

  const secrets = await getCandidateSecretsForSatellite(params.sourceSite);
  if (secrets.length === 0) {
    return { valid: false, reason: "Clé secrète HMAC non configurée sur Pay-Hub." };
  }

  // Test candidate amount representations ("25", "25.00", etc.) & metadata representations
  const amountCandidates = Array.from(
    new Set(
      [
        params.rawAmount?.trim(),
        String(params.amount),
        Number(params.amount).toFixed(2),
      ].filter(Boolean) as string[]
    )
  );

  const metadataCandidates = Array.from(
    new Set([
      params.rawMetadata ?? "",
      params.metadata && Object.keys(params.metadata).length > 0
        ? JSON.stringify(params.metadata)
        : "",
    ])
  );

  for (const secret of secrets) {
    for (const amt of amountCandidates) {
      for (const meta of metadataCandidates) {
        const expected = signCheckoutQueryParams(
          {
            amount: amt,
            currency: params.currency,
            metadata: meta,
            timestamp: params.timestamp,
          },
          secret
        );
        if (safeCompareStrings(cleanSig, expected)) {
          return { valid: true };
        }
      }
    }
  }

  return {
    valid: false,
    reason: "Signature de sécurité HMAC invalide : les paramètres (amount, currency ou metadata) ont été altérés.",
  };
}

/**
 * Extracts the pristine satellite metadata from Transaction.metadata,
 * stripping internal `_payhub` tracking fields and null legacy placeholders.
 */
export function extractCleanSatelliteMetadata(rawMetadata: any): Record<string, any> {
  if (!rawMetadata || typeof rawMetadata !== "object" || Array.isArray(rawMetadata)) {
    return {};
  }

  const result: Record<string, any> = {};
  const legacyInternalNullKeys = new Set(["invoiceId", "planId", "webhookUrl", "siteName"]);

  for (const [key, value] of Object.entries(rawMetadata)) {
    if (key === "_payhub") continue;
    if (legacyInternalNullKeys.has(key) && value === null) continue;
    result[key] = value;
  }

  return result;
}
