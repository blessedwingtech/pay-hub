import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createStripeCheckoutSession } from "@/lib/stripe";
import { createPayPalOrder } from "@/lib/paypal";
import { createMonCashPayment } from "@/lib/moncash";
import { PaymentProvider, TransactionType } from "@/lib/types";
import { convertHtgToUsd, convertUsdToHtg, getUsdToHtgRate } from "@/lib/currency";
import {
  getCheckoutSessionRecord,
  updateCheckoutSessionRecord,
  verifyCheckoutQuerySignature,
} from "@/lib/checkout-session";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();

    const sessionId: string | null = body.sessionId || body.session_id || null;
    const provider: PaymentProvider = (body.provider || "STRIPE").toUpperCase() as PaymentProvider;

    let userId: string;
    let email: string;
    let fullName: string | undefined;
    let numAmount: number;
    let currency: string;
    let sourceSite: string;
    let type: TransactionType;
    let planId: string | undefined;
    let invoiceId: string | null;
    let description: string | undefined;
    let returnUrl: string;
    let cancelUrl: string | undefined;
    let webhookUrl: string | null;
    let siteName: string | undefined;
    let accentColor: string | undefined;
    let logoText: string | undefined;
    let logoUrl: string | undefined;
    let cleanUserMetadata: Record<string, any> = {};

    // =========================================================================
    // MODE A: Tamper-Proof Server-Side Checkout Session (cs_...)
    // =========================================================================
    if (sessionId) {
      const session = await getCheckoutSessionRecord(sessionId);
      if (!session) {
        return NextResponse.json(
          { error: "Session de paiement introuvable ou invalide." },
          { status: 404 }
        );
      }
      if (session.status === "COMPLETED") {
        return NextResponse.json(
          { error: "Cette session de paiement a déjà été réglée." },
          { status: 409 }
        );
      }
      if (session.status === "EXPIRED") {
        return NextResponse.json(
          { error: "Cette session de paiement a expiré. Veuillez relancer l'opération depuis le site marchand." },
          { status: 410 }
        );
      }
      if (
        session.allowedProviders &&
        session.allowedProviders.length > 0 &&
        !session.allowedProviders.includes(provider)
      ) {
        return NextResponse.json(
          { error: `Le mode de paiement ${provider} n'est pas autorisé pour cette session.` },
          { status: 400 }
        );
      }

      // Financial & business fields are strictly locked from server-stored session
      userId = session.userId;
      email = (session.email || body.email || "").trim();
      fullName = (session.fullName || body.fullName || "").trim() || undefined;
      numAmount = Number(session.amount);
      currency = session.currency.toUpperCase();
      sourceSite = session.sourceSite.toUpperCase();
      type = session.type || "ONE_TIME";
      planId = session.planId;
      invoiceId = session.invoiceId || null;
      description = session.description;
      returnUrl = session.returnUrl;
      cancelUrl = session.cancelUrl || session.returnUrl;
      webhookUrl = session.webhookUrl || null;
      siteName = session.siteName;
      accentColor = session.accentColor;
      logoText = session.logoText;
      logoUrl = session.logoUrl;
      cleanUserMetadata =
        session.metadata && typeof session.metadata === "object"
          ? { ...session.metadata }
          : {};

      if (!email) {
        return NextResponse.json(
          { error: "Veuillez saisir une adresse email valide pour le reçu de paiement." },
          { status: 400 }
        );
      }
    }
    // =========================================================================
    // MODE B: Query-Param / Direct Checkout (with optional HMAC anti-tamper sig)
    // =========================================================================
    else {
      const rawSourceSite = body.sourceSite || body.source_site || "BITTONIK";
      sourceSite = String(rawSourceSite).toUpperCase().trim();
      userId = body.userId || body.user_id;
      email = (body.email || "").trim();
      fullName = body.fullName || body.full_name;
      numAmount = Number(body.amount);
      currency = String(body.currency || "USD").toUpperCase().trim();
      type = (body.type || "ONE_TIME") as TransactionType;
      planId = body.planId || body.plan_id;
      description = body.description;
      returnUrl = body.returnUrl || body.return_url;
      cancelUrl = body.cancelUrl || body.cancel_url;
      siteName = body.siteName || body.site_name;
      accentColor = body.accentColor || body.accent_color;
      logoText = body.logoText || body.logo_text;
      logoUrl = body.logoUrl || body.logo_url;

      const incomingMeta =
        body.metadata && typeof body.metadata === "object" && !Array.isArray(body.metadata)
          ? { ...body.metadata }
          : {};

      webhookUrl = body.webhookUrl || body.webhook_url || incomingMeta.webhookUrl || null;
      invoiceId = body.invoiceId || body.invoice_id || incomingMeta.invoiceId || null;
      cleanUserMetadata = incomingMeta;

      if (!userId || !email || !body.amount || !sourceSite || !returnUrl) {
        return NextResponse.json(
          { error: "Paramètres manquants (userId, email, amount, sourceSite, returnUrl requis)" },
          { status: 400 }
        );
      }

      if (isNaN(numAmount) || numAmount <= 0) {
        return NextResponse.json({ error: "Montant invalide" }, { status: 400 });
      }

      // Verify optional HMAC signature (anti-falsification on query-param URLs)
      const signature = body.signature || body.sig || null;
      const timestamp = body.timestamp || body.ts || null;
      const sigVerification = await verifyCheckoutQuerySignature({
        amount: numAmount,
        rawAmount: body.rawAmount,
        currency,
        metadata: cleanUserMetadata,
        rawMetadata: body.rawMetadata,
        sourceSite,
        signature,
        timestamp,
      });

      if (!sigVerification.valid) {
        return NextResponse.json(
          {
            error:
              sigVerification.reason ||
              "Signature de sécurité invalide : impossible de valider l'intégrité du montant.",
          },
          { status: 403 }
        );
      }
    }

    // Auto-register or update Satellite metadata in DB if provided
    try {
      await prisma.satellite.upsert({
        where: { code: sourceSite },
        update: {
          ...(siteName && { name: siteName }),
          ...(accentColor && { accentColor }),
          ...(logoText && { logoText }),
          ...(logoUrl && { logoUrl }),
          ...(webhookUrl && { webhookUrl }),
        },
        create: {
          code: sourceSite,
          name: siteName || sourceSite,
          accentColor: accentColor || "#3b82f6",
          logoText: logoText || sourceSite.slice(0, 2).toUpperCase(),
          logoUrl: logoUrl || null,
          webhookUrl: webhookUrl || null,
        },
      });
    } catch (satErr) {
      console.warn("[Checkout Create] Auto-register satellite warning:", satErr);
    }

    // Upsert Customer dynamically
    let customer = await prisma.customer.findUnique({
      where: {
        satelliteUserId_sourceSite: {
          satelliteUserId: userId,
          sourceSite,
        },
      },
    });

    if (!customer) {
      customer = await prisma.customer.create({
        data: {
          satelliteUserId: userId,
          sourceSite,
          email,
          name: fullName || null,
        },
      });
    }

    const isHtg = currency === "HTG";
    const exchangeRate = await getUsdToHtgRate();
    const intlAmount = isHtg
      ? Math.max(0.5, await convertHtgToUsd(numAmount))
      : numAmount;
    const intlCurrency = isHtg ? "USD" : currency;
    const htgAmount = isHtg ? numAmount : await convertUsdToHtg(numAmount);

    const settledAmount = provider === "MONCASH" ? htgAmount : intlAmount;
    const settledCurrency = provider === "MONCASH" ? "HTG" : intlCurrency;

    // Pre-create pending transaction preserving 100% of satellite metadata cleanly
    const transaction = await prisma.transaction.create({
      data: {
        customerId: customer.id,
        satelliteUserId: userId,
        sourceSite,
        amount: numAmount,
        currency,
        status: "PENDING",
        provider,
        type,
        description: description || null,
        returnUrl,
        cancelUrl: cancelUrl || returnUrl,
        webhookUrl: webhookUrl || null,
        invoiceId: invoiceId || null,
        metadata: {
          ...cleanUserMetadata,
          _payhub: {
            sessionId: sessionId || null,
            planId: planId || null,
            settledAmount,
            settledCurrency,
            exchangeRate,
          },
        },
      },
    });

    if (sessionId) {
      await updateCheckoutSessionRecord(sessionId, {
        status: "PROCESSING",
        transactionId: transaction.id,
        email,
        fullName,
      });
    }

    let checkoutUrl = "";
    let providerPaymentId = "";

    // 1. Stripe Checkout
    if (provider === "STRIPE") {
      const stripeRes = await createStripeCheckoutSession({
        amount: intlAmount,
        currency: intlCurrency,
        sourceSite,
        type,
        planId,
        description,
        customerEmail: email,
        customerName: fullName,
        satelliteUserId: userId,
        stripeCustomerId: customer.stripeCustomerId,
        returnUrl,
        cancelUrl,
        metadata: {
          transactionId: transaction.id,
          sessionId: sessionId || "",
          invoiceId: invoiceId || "",
          sourceSite,
          webhookUrl: webhookUrl || "",
        },
      });

      checkoutUrl = stripeRes.url;
      providerPaymentId = stripeRes.sessionId;
    }
    // 2. PayPal
    else if (provider === "PAYPAL") {
      const paypalRes = await createPayPalOrder({
        amount: intlAmount,
        currency: intlCurrency,
        sourceSite,
        type,
        description,
        returnUrl,
        cancelUrl,
        satelliteUserId: userId,
        transactionId: transaction.id,
      });

      checkoutUrl = paypalRes.approveUrl;
      providerPaymentId = paypalRes.orderId;
    }
    // 3. MonCash (Haiti Gourdes)
    else if (provider === "MONCASH") {
      const moncashRes = await createMonCashPayment({
        amount: htgAmount,
        orderId: transaction.id,
        sourceSite,
        satelliteUserId: userId,
        description: description || `Paiement ${sourceSite}`,
        returnUrl: `${returnUrl}${returnUrl.includes("?") ? "&" : "?"}order_id=${transaction.id}&provider=MONCASH`,
        customerEmail: email,
        customerFullName: fullName,
      });

      checkoutUrl = moncashRes.redirectUrl;
      providerPaymentId = moncashRes.paymentToken;
    } else {
      return NextResponse.json(
        { error: `Moyen de paiement ${provider} non supporté` },
        { status: 400 }
      );
    }

    // Update transaction with provider payment ID
    await prisma.transaction.update({
      where: { id: transaction.id },
      data: { providerPaymentId },
    });

    return NextResponse.json({
      success: true,
      transactionId: transaction.id,
      sessionId: sessionId || undefined,
      checkoutUrl,
      provider,
    });
  } catch (error: any) {
    console.error("[API checkout/create] Error:", error);

    const errorMessage = String(error?.message || "");
    const isUnavailable =
      errorMessage.includes("PROVIDER_UNAVAILABLE") ||
      errorMessage.includes("API Key") ||
      errorMessage.includes("Auth Error") ||
      errorMessage.includes("Authentication") ||
      errorMessage.includes("credentials") ||
      errorMessage.includes("invalid_client");

    if (isUnavailable) {
      return NextResponse.json(
        {
          error:
            "Ce mode de paiement est temporairement indisponible pour maintenance ou mise en service. Veuillez sélectionner une autre option (ex: PayPal, Carte Bancaire ou MonCash) pour compléter votre règlement.",
          isTemporaryUnavailable: true,
        },
        { status: 503 }
      );
    }

    return NextResponse.json(
      {
        error:
          "Une indisponibilité temporaire est survenue lors de l'initialisation du règlement. Veuillez sélectionner un autre mode de paiement ou réessayer dans un instant.",
        isTemporaryUnavailable: true,
      },
      { status: 500 }
    );
  }
}
