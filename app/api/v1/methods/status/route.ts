import { NextResponse } from "next/server";
import { isStripeConfigured } from "@/lib/stripe";
import { isPayPalConfigured } from "@/lib/paypal";
import { isMonCashConfigured, isMonCashDirectConfigured } from "@/lib/moncash";
import { isBazikConfigured } from "@/lib/bazik";
import { getUsdToHtgRate } from "@/lib/currency";

export const dynamic = "force-dynamic";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-PayHub-Api-Key",
  "Cache-Control": "no-store, max-age=0",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

/**
 * GET /api/v1/methods/status
 * Lightweight health & capability endpoint for payment gateways (STRIPE, PAYPAL, MONCASH).
 * Used by bittonik.com and Pay-Hub Checkout UI to hide/disable methods under maintenance.
 */
export async function GET() {
  try {
    const stripeActive = isStripeConfigured();
    const paypalActive = isPayPalConfigured();
    const moncashPayInActive = isMonCashConfigured();
    const moncashDirectB2CActive = isMonCashDirectConfigured();
    const bazikActive = isBazikConfigured();
    const usdToHtgRate = await getUsdToHtgRate();

    const methods = {
      STRIPE: {
        provider: "STRIPE",
        label: "Carte Bancaire / Apple Pay / Google Pay",
        available: stripeActive,
        status: stripeActive ? "ACTIVE" : "MAINTENANCE",
        supportedCurrencies: ["USD", "HTG", "EUR"], // HTG auto-converted to USD at effective rate
        nativeCurrencies: ["USD", "EUR"],
        settlementCurrency: "USD",
        payoutAvailable: stripeActive, // Requires Connected Account ID (acct_...)
        payoutRequirement: "stripe_connect_account_id",
        maintenanceMessage: stripeActive
          ? null
          : "Le paiement par Carte Bancaire est temporairement en maintenance.",
      },
      PAYPAL: {
        provider: "PAYPAL",
        label: "PayPal",
        available: paypalActive,
        status: paypalActive ? "ACTIVE" : "MAINTENANCE",
        supportedCurrencies: ["USD", "HTG", "EUR"], // HTG auto-converted to USD at effective rate
        nativeCurrencies: ["USD", "EUR"],
        settlementCurrency: "USD",
        payoutAvailable: paypalActive, // Requires PayPal Payouts permission on merchant account
        payoutRequirement: "paypal_email",
        maintenanceMessage: paypalActive
          ? null
          : "Le paiement via PayPal est temporairement en maintenance.",
      },
      MONCASH: {
        provider: "MONCASH",
        label: "MonCash (Digicel Haïti)",
        available: moncashPayInActive,
        status: moncashPayInActive ? "ACTIVE" : "MAINTENANCE",
        processor: bazikActive ? "BAZIK" : moncashDirectB2CActive ? "DIGICEL_DIRECT" : "NONE",
        supportedCurrencies: ["HTG", "USD", "EUR"], // USD/EUR auto-converted to HTG at effective rate
        nativeCurrencies: ["HTG"],
        settlementCurrency: "HTG",
        payoutAvailable: moncashDirectB2CActive, // Automated B2C requires direct Digicel Corporate B2C API keys
        payoutRequirement: "haiti_phone_number",
        maintenanceMessage: moncashPayInActive
          ? null
          : "Le paiement MonCash est temporairement en maintenance.",
      },
    };

    const activeMethods = Object.values(methods)
      .filter((m) => m.available)
      .map((m) => m.provider);

    return NextResponse.json(
      {
        success: true,
        timestamp: new Date().toISOString(),
        exchangeRate: {
          usdToHtg: usdToHtgRate,
        },
        activeMethods,
        methods,
      },
      { headers: CORS_HEADERS }
    );
  } catch (error: any) {
    console.error("[API v1/methods/status] Error:", error);
    return NextResponse.json(
      {
        success: false,
        error: "Impossible de vérifier l'état des passerelles.",
      },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}
