import { NextRequest, NextResponse } from "next/server";
import { verifySatelliteApiAuth } from "@/lib/auth";
import { createCheckoutSessionRecord } from "@/lib/checkout-session";
import { PaymentProvider, TransactionType } from "@/lib/types";

/**
 * POST /api/v1/checkout/sessions
 * Authenticated server-to-server endpoint for creating tamper-proof checkout sessions.
 * Headers:
 *   Authorization: Bearer <PAY_HUB_WEBHOOK_SECRET | PAY_HUB_API_KEY | SATELLITE_SECRET_KEY>
 *   (or X-PayHub-Api-Key: <KEY>)
 */
export async function POST(req: NextRequest) {
  try {
    let body: Record<string, any>;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { success: false, error: "Corps JSON invalide." },
        { status: 400 }
      );
    }

    const rawSourceSite = body.source_site || body.sourceSite || "BITTONIK";
    const sourceSite = String(rawSourceSite).toUpperCase().trim();

    const auth = await verifySatelliteApiAuth(req, sourceSite);
    if (!auth.authorized) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Non autorisé : clé API manquante ou invalide (utilisez Authorization: Bearer <SECRET> ou X-PayHub-Api-Key).",
        },
        { status: 401 }
      );
    }

    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return NextResponse.json(
        { success: false, error: "Paramètre 'amount' requis et doit être strictement positif." },
        { status: 400 }
      );
    }

    const currency = String(body.currency || "USD").toUpperCase().trim();
    if (!["USD", "HTG", "EUR"].includes(currency)) {
      return NextResponse.json(
        { success: false, error: "Devise non supportée. Valeurs acceptées : USD, HTG, EUR." },
        { status: 400 }
      );
    }

    const returnUrl = body.return_url || body.returnUrl;
    if (!returnUrl || typeof returnUrl !== "string") {
      return NextResponse.json(
        { success: false, error: "Paramètre 'return_url' (ou 'returnUrl') obligatoire." },
        { status: 400 }
      );
    }

    const cancelUrl = body.cancel_url || body.cancelUrl || returnUrl;
    const webhookUrl = body.webhook_url || body.webhookUrl || null;
    const metadata =
      body.metadata && typeof body.metadata === "object" && !Array.isArray(body.metadata)
        ? body.metadata
        : {};

    const rawType = String(body.type || "ONE_TIME").toUpperCase().trim();
    const type: TransactionType = ["ONE_TIME", "SUBSCRIPTION", "DONATION"].includes(rawType)
      ? (rawType as TransactionType)
      : "ONE_TIME";

    const rawAllowed = body.allowed_providers || body.allowedProviders;
    let allowedProviders: PaymentProvider[] | undefined = undefined;
    if (Array.isArray(rawAllowed) && rawAllowed.length > 0) {
      const valid = rawAllowed
        .map((p: any) => String(p).toUpperCase().trim())
        .filter((p: string) => ["STRIPE", "PAYPAL", "MONCASH"].includes(p)) as PaymentProvider[];
      if (valid.length > 0) allowedProviders = valid;
    }

    const { session, checkoutUrl } = await createCheckoutSessionRecord({
      sourceSite: auth.satelliteCode || sourceSite,
      userId:
        body.user_id ||
        body.userId ||
        (metadata.user_id !== undefined ? String(metadata.user_id) : undefined) ||
        undefined,
      email: body.email || body.customer_email || body.customerEmail,
      fullName: body.full_name || body.fullName || body.customer_name || body.customerName,
      amount,
      currency,
      type,
      planId: body.plan_id || body.planId,
      invoiceId: body.invoice_id || body.invoiceId,
      description: body.description,
      returnUrl,
      cancelUrl,
      webhookUrl,
      metadata,
      allowedProviders,
      siteName: body.site_name || body.siteName,
      accentColor: body.accent_color || body.accentColor,
      logoText: body.logo_text || body.logoText,
      logoUrl: body.logo_url || body.logoUrl,
      expiresInSeconds: Number(body.expires_in || body.expiresIn) || undefined,
    });

    return NextResponse.json(
      {
        success: true,
        session_id: session.id,
        sessionId: session.id,
        checkout_url: checkoutUrl,
        checkoutUrl,
        amount: session.amount,
        currency: session.currency,
        source_site: session.sourceSite,
        status: session.status,
        expires_at: session.expiresAt,
      },
      { status: 201 }
    );
  } catch (error: any) {
    console.error("[API v1/checkout/sessions POST] Error:", error);
    return NextResponse.json(
      { success: false, error: error?.message || "Erreur interne lors de la création de session." },
      { status: 500 }
    );
  }
}
