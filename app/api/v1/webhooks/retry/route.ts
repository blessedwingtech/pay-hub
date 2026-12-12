import { NextRequest, NextResponse } from "next/server";
import { verifySatelliteApiAuth } from "@/lib/auth";
import { processPendingWebhookRetries } from "@/lib/webhook-dispatcher";

/**
 * POST /api/v1/webhooks/retry
 * Manually or via cron triggers processing of queued outbound webhook retries.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await verifySatelliteApiAuth(req);
    const cronSecret = process.env.CRON_SECRET;
    const authHeader = req.headers.get("authorization");
    const isCron = Boolean(cronSecret && authHeader === `Bearer ${cronSecret}`);

    if (!auth.authorized && !isCron) {
      return NextResponse.json(
        { success: false, error: "Non autorisé." },
        { status: 401 }
      );
    }

    let body: Record<string, any> = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }

    const result = await processPendingWebhookRetries({
      forceAllPending: Boolean(body.force),
      includeFailed: Boolean(body.includeFailed),
      limit: Number(body.limit) || 25,
    });

    return NextResponse.json({
      success: true,
      timestamp: new Date().toISOString(),
      ...result,
    });
  } catch (err: any) {
    console.error("[API v1/webhooks/retry] Error:", err);
    return NextResponse.json(
      { success: false, error: err?.message || "Erreur lors du traitement des retries." },
      { status: 500 }
    );
  }
}
