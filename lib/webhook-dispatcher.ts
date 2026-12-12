import crypto from "crypto";
import { prisma } from "./prisma";
import { PayHubWebhookPayload, PaymentProvider, SatelliteSite } from "./types";
import {
  extractCleanSatelliteMetadata,
  updateCheckoutSessionRecord,
} from "./checkout-session";

// Retry backoff schedule in milliseconds:
// Attempt 1: immediate (0s)
// Attempt 2: +15s
// Attempt 3: +60s (1m)
// Attempt 4: +300s (5m)
// Attempt 5: +1800s (30m)
const RETRY_DELAYS_MS = [15_000, 60_000, 300_000, 1_800_000];
export const MAX_WEBHOOK_ATTEMPTS = 1 + RETRY_DELAYS_MS.length; // 5 total attempts

let retrySweeperStarted = false;

/**
 * Generates an HMAC-SHA256 signature for outgoing webhook payloads.
 */
export function generateWebhookSignature(payloadString: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(payloadString).digest("hex");
}

/**
 * Generates a timestamp-bound HMAC-SHA256 signature (v2 anti-replay format):
 * HMAC_SHA256(`${timestamp}.${payloadString}`, secret)
 */
export function generateTimestampedWebhookSignature(
  payloadString: string,
  timestamp: string,
  secret: string
): string {
  return crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${payloadString}`)
    .digest("hex");
}

/**
 * Resolves the destination webhook URL dynamically:
 * Priority 1: Explicit targetWebhookUrl passed directly (from transaction or checkout session)
 * Priority 2: Database record in Satellite table (if registered)
 * Priority 3: Environment variable (e.g. `${SITE}_WEBHOOK_URL`, e.g. `BITTONIK_WEBHOOK_URL`)
 */
export async function resolveSatelliteWebhookUrl(
  site: SatelliteSite,
  explicitUrl?: string | null
): Promise<{ url: string | null; secret: string }> {
  const defaultSecret = process.env.PAY_HUB_WEBHOOK_SECRET || "default_pay_hub_secret";
  const cleanSite = (site || "BITTONIK").toUpperCase().trim();

  let customSecret: string | null = null;
  let dbUrl: string | null = null;

  // Check Database for registered Satellite (also retrieves custom secretKey if configured)
  try {
    const registered = await prisma.satellite.findUnique({
      where: { code: cleanSite },
    });
    if (registered && registered.isActive) {
      if (registered.secretKey) customSecret = registered.secretKey;
      if (registered.webhookUrl) dbUrl = registered.webhookUrl;
    }
  } catch (err) {
    console.warn(`[Webhook Dispatcher] Failed to query Satellite table for ${cleanSite}:`, err);
  }

  const effectiveSecret = customSecret || defaultSecret;

  if (explicitUrl && explicitUrl.trim().length > 0) {
    return { url: explicitUrl.trim(), secret: effectiveSecret };
  }

  if (dbUrl) {
    return { url: dbUrl, secret: effectiveSecret };
  }

  // Fallback to environment variable (e.g. BITTONIK_WEBHOOK_URL, PRESSTONIK_WEBHOOK_URL)
  const envKey = `${cleanSite}_WEBHOOK_URL`;
  const envUrl = process.env[envKey] || null;

  return { url: envUrl, secret: effectiveSecret };
}

/**
 * Formats retry scheduling metadata inside WebhookEvent.lastError without altering SQL schema.
 */
function encodeRetryMetadata(nextRetryIso: string, targetUrl: string, errorMsg: string): string {
  return `[RETRY_AT=${nextRetryIso}|URL=${targetUrl}] ${errorMsg}`.slice(0, 900);
}

function parseRetryMetadata(lastError?: string | null): {
  retryAtMs: number | null;
  targetUrl: string | null;
} {
  if (!lastError || !lastError.startsWith("[RETRY_AT=")) {
    return { retryAtMs: null, targetUrl: null };
  }
  const match = lastError.match(/^\[RETRY_AT=([^|\]]+)\|URL=([^\]]+)\]/);
  if (!match) return { retryAtMs: null, targetUrl: null };
  const ms = Date.parse(match[1]);
  return {
    retryAtMs: Number.isFinite(ms) ? ms : null,
    targetUrl: match[2] || null,
  };
}

function isRetryableHttpStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

/**
 * Atomically transitions a Transaction to COMPLETED once (idempotency guard against duplicate provider callbacks).
 * Also marks any linked CheckoutSession as COMPLETED.
 */
export async function completeTransactionAtomically(params: {
  transactionId: string;
  providerPaymentId?: string;
  extraPayhubMeta?: Record<string, any>;
}): Promise<{
  alreadyCompleted: boolean;
  transaction: any | null;
}> {
  const existing = await prisma.transaction.findUnique({
    where: { id: params.transactionId },
  });

  if (!existing) {
    return { alreadyCompleted: false, transaction: null };
  }

  if (existing.status === "COMPLETED" || existing.status === "REFUNDED") {
    return { alreadyCompleted: true, transaction: existing };
  }

  const currentMeta =
    existing.metadata && typeof existing.metadata === "object" && !Array.isArray(existing.metadata)
      ? (existing.metadata as Record<string, any>)
      : {};
  const currentPayhub =
    currentMeta._payhub && typeof currentMeta._payhub === "object"
      ? currentMeta._payhub
      : {};

  const mergedMetadata = params.extraPayhubMeta
    ? {
        ...currentMeta,
        _payhub: {
          ...currentPayhub,
          ...params.extraPayhubMeta,
        },
      }
    : currentMeta;

  const claim = await prisma.transaction.updateMany({
    where: {
      id: params.transactionId,
      status: { notIn: ["COMPLETED", "REFUNDED"] },
    },
    data: {
      status: "COMPLETED",
      ...(params.providerPaymentId ? { providerPaymentId: params.providerPaymentId } : {}),
      metadata: mergedMetadata as any,
    },
  });

  const refreshed = await prisma.transaction.findUnique({
    where: { id: params.transactionId },
  });

  if (claim.count === 0) {
    return { alreadyCompleted: true, transaction: refreshed };
  }

  const linkedSessionId = currentPayhub?.sessionId;
  if (linkedSessionId && typeof linkedSessionId === "string") {
    await updateCheckoutSessionRecord(linkedSessionId, { status: "COMPLETED" }).catch(() => {});
  }

  return { alreadyCompleted: false, transaction: refreshed };
}

/**
 * Builds the strict, standardized webhook `data` object for all payment events
 * (`payment.completed`, `payment.failed`, `payment.refunded`, `payment.disputed`),
 * guaranteeing `transactionId`, `amount`, `currency`, `paymentMethod`, `provider`,
 * `providerFee`, and 100% preserved satellite `metadata`.
 */
export function buildStandardTransactionWebhookData(
  transaction: {
    id: string;
    satelliteUserId: string;
    amount: any;
    currency: string;
    status: string;
    provider: PaymentProvider | string;
    type: any;
    invoiceId?: string | null;
    metadata?: any;
  },
  overrides?: {
    amount?: number;
    currency?: string;
    status?: string;
    paymentMethod?: string;
    providerFee?: number | null;
    planId?: string;
    reason?: string;
    refundId?: string;
    disputeId?: string;
    disputeStatus?: string;
    providerDetails?: Record<string, any>;
  }
): PayHubWebhookPayload["data"] {
  const rawMeta =
    transaction.metadata && typeof transaction.metadata === "object" && !Array.isArray(transaction.metadata)
      ? (transaction.metadata as Record<string, any>)
      : {};
  const internalMeta =
    rawMeta._payhub && typeof rawMeta._payhub === "object" ? rawMeta._payhub : {};

  const preservedMetadata = extractCleanSatelliteMetadata(rawMeta);
  const method = overrides?.paymentMethod || String(transaction.provider);
  const canonicalAmount =
    overrides?.amount !== undefined ? Number(overrides.amount) : Number(transaction.amount);
  const canonicalCurrency = (overrides?.currency || transaction.currency || "USD").toUpperCase();

  return {
    transactionId: transaction.id,
    satelliteUserId: transaction.satelliteUserId,
    amount: canonicalAmount,
    currency: canonicalCurrency,
    ...(internalMeta.settledAmount !== undefined
      ? { settledAmount: Number(internalMeta.settledAmount) }
      : {}),
    ...(internalMeta.settledCurrency
      ? { settledCurrency: String(internalMeta.settledCurrency) }
      : {}),
    ...(internalMeta.exchangeRate !== undefined
      ? { exchangeRate: Number(internalMeta.exchangeRate) }
      : {}),
    paymentMethod: method,
    provider: method, // Preserved for 100% backward compatibility
    providerFee:
      overrides?.providerFee !== undefined && overrides.providerFee !== null
        ? Number(overrides.providerFee)
        : null,
    status: overrides?.status || transaction.status,
    type: transaction.type,
    ...(overrides?.planId || internalMeta.planId
      ? { planId: overrides?.planId || internalMeta.planId }
      : {}),
    ...(transaction.invoiceId ? { invoiceId: transaction.invoiceId } : {}),
    ...(overrides?.reason ? { reason: overrides.reason } : {}),
    ...(overrides?.refundId ? { refundId: overrides.refundId } : {}),
    ...(overrides?.disputeId ? { disputeId: overrides.disputeId } : {}),
    ...(overrides?.disputeStatus ? { disputeStatus: overrides.disputeStatus } : {}),
    metadata: preservedMetadata,
    ...(overrides?.providerDetails ? { providerDetails: overrides.providerDetails } : {}),
  };
}

/**
 * Executes a single HTTP POST delivery attempt for a webhook payload.
 */
async function performWebhookHttpAttempt(params: {
  targetUrl: string;
  secret: string;
  payload: PayHubWebhookPayload;
  attemptNumber: number;
}): Promise<{
  delivered: boolean;
  retryable: boolean;
  statusCode?: number;
  error?: string;
}> {
  const payloadString = JSON.stringify(params.payload);
  const unixTimestamp = Math.floor(Date.now() / 1000).toString();
  const signature = generateWebhookSignature(payloadString, params.secret);
  const signatureV2 = generateTimestampedWebhookSignature(
    payloadString,
    unixTimestamp,
    params.secret
  );

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000); // 10s timeout

    const response = await fetch(params.targetUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "BitTonik-PayHub/1.1",
        "X-PayHub-Signature": `sha256=${signature}`,
        "X-PayHub-Timestamp": unixTimestamp,
        "X-PayHub-Signature-V2": `t=${unixTimestamp},v1=${signatureV2}`,
        "X-PayHub-Event": params.payload.eventType,
        "X-PayHub-Event-Id": params.payload.eventId,
        "X-PayHub-Delivery-Attempt": String(params.attemptNumber),
        "X-PayHub-Site": params.payload.sourceSite,
      },
      body: payloadString,
      signal: controller.signal,
    });

    clearTimeout(timeout);

    if (response.ok) {
      return {
        delivered: true,
        retryable: false,
        statusCode: response.status,
      };
    }

    let responseText = "";
    try {
      responseText = await response.text();
    } catch {
      // ignore
    }

    return {
      delivered: false,
      retryable: isRetryableHttpStatus(response.status),
      statusCode: response.status,
      error: `HTTP ${response.status}: ${responseText.slice(0, 300)}`,
    };
  } catch (fetchErr: any) {
    return {
      delivered: false,
      retryable: true, // Network error / DNS / Timeout are always retryable
      error: fetchErr?.message || "Network / Timeout Error",
    };
  }
}

/**
 * Schedules an in-process timer for exponential backoff retry and ensures the DB sweeper is active.
 */
function scheduleInProcessRetry(webhookLogId: string, delayMs: number) {
  ensureWebhookRetrySweeper();
  const timer = setTimeout(() => {
    retrySingleWebhookEvent(webhookLogId).catch((err) =>
      console.error(`[Webhook Retry] Timer error for ${webhookLogId}:`, err)
    );
  }, delayMs);

  if (typeof (timer as any)?.unref === "function") {
    (timer as any).unref();
  }
}

/**
 * Starts a singleton 60-second background sweeper inside the Node.js server
 * so pending retries survive across container restarts.
 */
export function ensureWebhookRetrySweeper() {
  if (retrySweeperStarted || typeof setInterval === "undefined") return;
  retrySweeperStarted = true;

  const interval = setInterval(() => {
    processPendingWebhookRetries().catch((err) =>
      console.warn("[Webhook Retry Sweeper] Error:", err)
    );
  }, 60_000);

  if (typeof (interval as any)?.unref === "function") {
    (interval as any).unref();
  }
}

/**
 * Attempts redelivery of a specific PENDING outbound WebhookEvent by ID.
 */
export async function retrySingleWebhookEvent(webhookLogId: string): Promise<boolean> {
  try {
    const record = await prisma.webhookEvent.findUnique({
      where: { id: webhookLogId },
    });

    if (!record || record.direction !== "OUTBOUND" || record.status === "DELIVERED") {
      return true;
    }

    if (record.attempts >= MAX_WEBHOOK_ATTEMPTS) {
      await prisma.webhookEvent.update({
        where: { id: record.id },
        data: { status: "FAILED" },
      });
      return false;
    }

    const parsedMeta = parseRetryMetadata(record.lastError);
    const { url: resolvedUrl, secret } = await resolveSatelliteWebhookUrl(
      record.sourceSite || "BITTONIK",
      parsedMeta.targetUrl
    );

    if (!resolvedUrl) {
      await prisma.webhookEvent.update({
        where: { id: record.id },
        data: {
          status: "FAILED",
          lastError: `No webhook URL configured for satellite "${record.sourceSite}"`,
        },
      });
      return false;
    }

    const nextAttemptNumber = record.attempts + 1;
    const payload = record.payload as unknown as PayHubWebhookPayload;

    const attemptRes = await performWebhookHttpAttempt({
      targetUrl: resolvedUrl,
      secret,
      payload,
      attemptNumber: nextAttemptNumber,
    });

    if (attemptRes.delivered) {
      await prisma.webhookEvent.update({
        where: { id: record.id },
        data: {
          status: "DELIVERED",
          attempts: nextAttemptNumber,
          responseStatus: attemptRes.statusCode,
          lastError: null,
        },
      });
      return true;
    }

    const canRetryAgain = attemptRes.retryable && nextAttemptNumber < MAX_WEBHOOK_ATTEMPTS;
    if (canRetryAgain) {
      const nextDelayMs =
        RETRY_DELAYS_MS[nextAttemptNumber - 1] || RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1];
      const nextRetryIso = new Date(Date.now() + nextDelayMs).toISOString();

      await prisma.webhookEvent.update({
        where: { id: record.id },
        data: {
          status: "PENDING",
          attempts: nextAttemptNumber,
          responseStatus: attemptRes.statusCode ?? null,
          lastError: encodeRetryMetadata(
            nextRetryIso,
            resolvedUrl,
            attemptRes.error || "Retryable failure"
          ),
        },
      });

      scheduleInProcessRetry(record.id, nextDelayMs);
      return false;
    }

    await prisma.webhookEvent.update({
      where: { id: record.id },
      data: {
        status: "FAILED",
        attempts: nextAttemptNumber,
        responseStatus: attemptRes.statusCode ?? null,
        lastError: attemptRes.error || "Max retry attempts exhausted",
      },
    });
    return false;
  } catch (err) {
    console.error(`[Webhook Retry] Unexpected error for ${webhookLogId}:`, err);
    return false;
  }
}

/**
 * Sweeps and processes all due OUTBOUND PENDING webhook retries stored in PostgreSQL.
 * Safe to invoke from cron jobs, admin endpoints, or background interval.
 */
export async function processPendingWebhookRetries(options?: {
  forceAllPending?: boolean;
  includeFailed?: boolean;
  limit?: number;
}): Promise<{ processed: number; delivered: number; remaining: number }> {
  const nowMs = Date.now();
  const statuses: ("PENDING" | "FAILED")[] = options?.includeFailed
    ? ["PENDING", "FAILED"]
    : ["PENDING"];

  const candidates = await prisma.webhookEvent.findMany({
    where: {
      direction: "OUTBOUND",
      status: { in: statuses },
      attempts: { lt: MAX_WEBHOOK_ATTEMPTS },
    },
    orderBy: { createdAt: "asc" },
    take: options?.limit || 25,
  });

  let processed = 0;
  let delivered = 0;
  let remaining = 0;

  for (const event of candidates) {
    const { retryAtMs } = parseRetryMetadata(event.lastError);
    const isDue =
      options?.forceAllPending ||
      retryAtMs === null ||
      nowMs >= retryAtMs;

    if (!isDue) {
      remaining++;
      continue;
    }

    processed++;
    const ok = await retrySingleWebhookEvent(event.id);
    if (ok) delivered++;
    else remaining++;
  }

  return { processed, delivered, remaining };
}

/**
 * Dispatches an outbound webhook event to the appropriate satellite application
 * with HMAC-SHA256 signature (`X-PayHub-Signature`), anti-replay timestamp (`X-PayHub-Timestamp`),
 * and automatic exponential backoff retries on network/5xx errors.
 */
export async function dispatchWebhookToSatellite(params: {
  eventType: string;
  sourceSite: SatelliteSite;
  targetWebhookUrl?: string | null;
  data: PayHubWebhookPayload["data"];
}): Promise<{
  delivered: boolean;
  queuedForRetry?: boolean;
  webhookEventId?: string | null;
  statusCode?: number;
  error?: string;
}> {
  const cleanSite = (params.sourceSite || "BITTONIK").toUpperCase().trim();
  const { url: targetUrl, secret } = await resolveSatelliteWebhookUrl(
    cleanSite,
    params.targetWebhookUrl
  );

  const normalizedEventType = params.eventType;
  const nowIso = new Date().toISOString();

  const payload: PayHubWebhookPayload = {
    eventId: `evt_${Date.now()}_${crypto.randomBytes(5).toString("hex")}`,
    eventType: normalizedEventType,
    event: normalizedEventType,
    timestamp: nowIso,
    sourceSite: cleanSite,
    data: params.data,
  };

  let webhookLogId: string | null = null;
  try {
    const log = await prisma.webhookEvent.create({
      data: {
        direction: "OUTBOUND",
        provider: cleanSite,
        sourceSite: cleanSite,
        eventType: normalizedEventType,
        payload: payload as any,
        status: "PENDING",
        attempts: 1,
      },
    });
    webhookLogId = log.id;
  } catch (dbErr) {
    console.error("[Webhook Dispatcher] Failed to save initial webhookEvent:", dbErr);
  }

  if (!targetUrl) {
    console.warn(`[Webhook Dispatcher] No webhook URL configured or passed for site "${cleanSite}"`);
    if (webhookLogId) {
      await prisma.webhookEvent
        .update({
          where: { id: webhookLogId },
          data: {
            status: "FAILED",
            lastError: `No webhook URL found for satellite "${cleanSite}". Pass webhook_url during checkout session creation or set ${cleanSite}_WEBHOOK_URL.`,
          },
        })
        .catch(() => {});
    }
    return {
      delivered: false,
      webhookEventId: webhookLogId,
      error: `No destination webhook URL for ${cleanSite}`,
    };
  }

  // Attempt 1 (Immediate delivery)
  const attemptRes = await performWebhookHttpAttempt({
    targetUrl,
    secret,
    payload,
    attemptNumber: 1,
  });

  if (attemptRes.delivered) {
    if (webhookLogId) {
      await prisma.webhookEvent
        .update({
          where: { id: webhookLogId },
          data: {
            status: "DELIVERED",
            responseStatus: attemptRes.statusCode,
            lastError: null,
          },
        })
        .catch(() => {});
    }
    return {
      delivered: true,
      webhookEventId: webhookLogId,
      statusCode: attemptRes.statusCode,
    };
  }

  // Schedule exponential backoff retries if retryable (5xx, 429, 408, timeout, network error)
  if (attemptRes.retryable && webhookLogId) {
    const firstRetryDelayMs = RETRY_DELAYS_MS[0]; // 15s
    const nextRetryIso = new Date(Date.now() + firstRetryDelayMs).toISOString();

    await prisma.webhookEvent
      .update({
        where: { id: webhookLogId },
        data: {
          status: "PENDING",
          responseStatus: attemptRes.statusCode ?? null,
          lastError: encodeRetryMetadata(
            nextRetryIso,
            targetUrl,
            attemptRes.error || "Network / 5xx error"
          ),
        },
      })
      .catch(() => {});

    scheduleInProcessRetry(webhookLogId, firstRetryDelayMs);

    console.warn(
      `[Webhook Dispatcher] Delivery attempt 1 failed for ${targetUrl} (${attemptRes.error}). Queued retry #2 in ${firstRetryDelayMs / 1000}s.`
    );

    return {
      delivered: false,
      queuedForRetry: true,
      webhookEventId: webhookLogId,
      statusCode: attemptRes.statusCode,
      error: attemptRes.error,
    };
  }

  // Permanent failure (e.g. 400 / 401 / 404)
  if (webhookLogId) {
    await prisma.webhookEvent
      .update({
        where: { id: webhookLogId },
        data: {
          status: "FAILED",
          responseStatus: attemptRes.statusCode ?? null,
          lastError: attemptRes.error || "Non-retryable client error",
        },
      })
      .catch(() => {});
  }

  return {
    delivered: false,
    queuedForRetry: false,
    webhookEventId: webhookLogId,
    statusCode: attemptRes.statusCode,
    error: attemptRes.error,
  };
}
