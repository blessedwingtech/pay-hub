import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { executeStripePayout, isStripeConfigured } from "@/lib/stripe";
import { executePayPalPayout, isPayPalConfigured } from "@/lib/paypal";
import { executeMonCashPayout, isMonCashDirectConfigured } from "@/lib/moncash";
import { dispatchWebhookToSatellite } from "@/lib/webhook-dispatcher";
import { SatelliteSite, PayoutChannel, PayoutRequestParams } from "@/lib/types";
import { verifySatelliteApiAuth } from "@/lib/auth";
import { convertUsdToHtg, getUsdToHtgRate } from "@/lib/currency";

export async function POST(req: NextRequest) {
  try {
    const body: PayoutRequestParams = await req.json();
    const rawSourceSite = body.sourceSite || (body as any).source_site || "BITTONIK";
    const sourceSite = String(rawSourceSite).toUpperCase().trim() as SatelliteSite;

    // Security check: verify API Key / Bearer Token
    const auth = await verifySatelliteApiAuth(req, sourceSite);
    if (!auth.authorized) {
      return NextResponse.json(
        { error: "Non autorisé : clé secrète Pay-Hub invalide ou manquante." },
        { status: 401 }
      );
    }

    const sellerId = body.sellerId || (body as any).seller_id || (body as any).beneficiary_id;
    const { amount, currency = "USD", destination, metadata = {} } = body;
    const channel = String(body.channel || "").toUpperCase().trim() as PayoutChannel;
    const webhookUrl = body.webhookUrl || (body as any).webhook_url || null;

    if (!sellerId || !sourceSite || !amount || !channel || !destination) {
      return NextResponse.json(
        { error: "Champs requis manquants: sellerId, sourceSite, amount, channel, destination" },
        { status: 400 }
      );
    }

    const numAmount = Number(amount);
    if (isNaN(numAmount) || numAmount <= 0) {
      return NextResponse.json({ error: "Montant de retrait invalide" }, { status: 400 });
    }

    // Upfront check whether automated B2C payout credentials are active for this channel
    if (channel === "STRIPE" && !isStripeConfigured()) {
      return NextResponse.json(
        {
          success: false,
          code: "CHANNEL_PAYOUT_UNAVAILABLE",
          error: "Le décaissement automatique Stripe Connect n'est pas activé sur Pay-Hub.",
        },
        { status: 503 }
      );
    }
    if (channel === "PAYPAL" && !isPayPalConfigured()) {
      return NextResponse.json(
        {
          success: false,
          code: "CHANNEL_PAYOUT_UNAVAILABLE",
          error: "Le décaissement automatique PayPal Payouts n'est pas activé sur Pay-Hub.",
        },
        { status: 503 }
      );
    }
    if (channel === "MONCASH" && !isMonCashDirectConfigured()) {
      return NextResponse.json(
        {
          success: false,
          code: "CHANNEL_PAYOUT_UNAVAILABLE",
          error:
            "Le décaissement automatique B2C MonCash requiert des clés Digicel Corporate B2C dédiées. Veuillez traiter ce retrait via validation manuelle admin.",
        },
        { status: 503 }
      );
    }

    const cleanCurrency = currency.toUpperCase().trim();
    const preservedMeta =
      metadata && typeof metadata === "object" && !Array.isArray(metadata)
        ? { ...metadata }
        : {};

    // Create pending payout record
    const payout = await prisma.payout.create({
      data: {
        sellerId: String(sellerId),
        sourceSite,
        amount: numAmount,
        currency: cleanCurrency,
        channel,
        destination,
        status: "PROCESSING",
        metadata: preservedMeta as any,
      },
    });

    let providerPayoutId: string | null = null;
    let payoutStatus: "SUCCEEDED" | "PROCESSING" | "FAILED" = "PROCESSING";
    let failureReason: string | null = null;
    let settledHtgAmount: number | undefined = undefined;
    let exchangeRateUsed: number | undefined = undefined;

    try {
      if (channel === "STRIPE") {
        const stripeRes = await executeStripePayout({
          amount: numAmount,
          currency: cleanCurrency,
          destinationAccount: destination,
          description: `Retrait ${sourceSite} Bénéficiaire ${sellerId}`,
          metadata: { payoutId: payout.id, sellerId: String(sellerId), sourceSite },
        });
        providerPayoutId = stripeRes.transferId;
        payoutStatus = "SUCCEEDED";
      } else if (channel === "PAYPAL") {
        const paypalRes = await executePayPalPayout({
          amount: numAmount,
          currency: cleanCurrency,
          recipientEmail: destination,
          sellerId: String(sellerId),
          note: `Reversement ${sourceSite} - ${sellerId}`,
        });
        providerPayoutId = paypalRes.payoutBatchId;
        payoutStatus = "PROCESSING"; // PayPal batch starts in PENDING/PROCESSING until webhook
      } else if (channel === "MONCASH") {
        exchangeRateUsed = await getUsdToHtgRate();
        settledHtgAmount =
          cleanCurrency === "HTG" ? Math.round(numAmount) : await convertUsdToHtg(numAmount);

        const moncashRes = await executeMonCashPayout({
          amount: settledHtgAmount,
          phoneNumber: destination,
          sellerId: String(sellerId),
        });
        providerPayoutId = moncashRes.disbursementId;
        payoutStatus = "SUCCEEDED";
      } else {
        throw new Error(`Canal de reversement non supporté: ${channel}`);
      }
    } catch (execErr: any) {
      payoutStatus = "FAILED";
      failureReason = execErr?.message || "Erreur lors de l'exécution du reversement";
      console.error("[Payout Execute] Error:", execErr);
    }

    // Update payout status in database
    const updatedPayout = await prisma.payout.update({
      where: { id: payout.id },
      data: {
        status: payoutStatus,
        providerPayoutId,
        failureReason,
      },
    });

    // Notify satellite via signed webhook (only final states SUCCEEDED or FAILED; PROCESSING waits for PayPal webhook)
    if (payoutStatus === "SUCCEEDED" || payoutStatus === "FAILED") {
      await dispatchWebhookToSatellite({
        eventType: payoutStatus === "SUCCEEDED" ? "payout.succeeded" : "payout.failed",
        sourceSite,
        targetWebhookUrl: webhookUrl,
        data: {
          payoutId: updatedPayout.id,
          sellerId: String(sellerId),
          amount: numAmount,
          currency: cleanCurrency,
          ...(settledHtgAmount !== undefined ? { settledAmount: settledHtgAmount, settledCurrency: "HTG" } : {}),
          ...(exchangeRateUsed !== undefined ? { exchangeRate: exchangeRateUsed } : {}),
          status: payoutStatus,
          provider: channel,
          paymentMethod: channel,
          destination,
          reason: failureReason || undefined,
          metadata: preservedMeta,
          providerDetails: {
            providerPayoutId,
            failureReason,
          },
        },
      });
    }

    if (payoutStatus === "FAILED") {
      return NextResponse.json(
        {
          success: false,
          payoutId: payout.id,
          error: failureReason,
        },
        { status: 502 }
      );
    }

    return NextResponse.json({
      success: true,
      payoutId: payout.id,
      status: payoutStatus,
      providerPayoutId,
      ...(settledHtgAmount !== undefined ? { settledAmount: settledHtgAmount, settledCurrency: "HTG" } : {}),
    });
  } catch (error: any) {
    console.error("[API payouts/create] Uncaught Error:", error);
    return NextResponse.json(
      { error: error?.message || "Erreur interne du serveur lors du retrait" },
      { status: 500 }
    );
  }
}
