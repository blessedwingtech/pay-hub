import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createCheckoutSessionRecord } from "@/lib/checkout-session";

export const dynamic = "force-dynamic";

/**
 * GET /pay/[invoiceRef]
 * Clean, short, zero-query-param payment URL for emails & WhatsApp (e.g. https://pay.bittonik.com/pay/INV-2026-0002).
 * Eliminates Gmail anti-phishing false positives caused by long URLs containing `?email=...&amount=...`,
 * AND automatically creates a tamper-proof server-side CheckoutSession (`cs_...`) for the invoice!
 */
export async function GET(
  _req: NextRequest,
  context: { params: { invoiceRef: string } }
) {
  const appUrl = (
    process.env.NEXT_PUBLIC_APP_URL || "https://pay.bittonik.com"
  ).replace(/\/+$/, "");

  try {
    const rawRef = decodeURIComponent(context.params?.invoiceRef || "").trim();
    if (!rawRef) {
      return NextResponse.redirect(`${appUrl}/portal`);
    }

    const invoice = await prisma.invoice.findFirst({
      where: {
        OR: [{ invoiceNumber: rawRef }, { id: rawRef }],
      },
      include: { contract: true },
    });

    if (!invoice) {
      return NextResponse.redirect(`${appUrl}/portal`);
    }

    // If invoice is already paid, redirect cleanly to confirmation page
    if (invoice.status === "PAID") {
      return NextResponse.redirect(
        `${appUrl}/success?invoice_id=${encodeURIComponent(invoice.id)}&provider=${encodeURIComponent(
          invoice.paymentProvider || "PAYHUB"
        )}`
      );
    }

    // Create a tamper-proof server-side checkout session for this invoice
    const { checkoutUrl } = await createCheckoutSessionRecord({
      sourceSite: invoice.sourceSite,
      userId: `client_${invoice.clientEmail}`,
      email: invoice.clientEmail,
      fullName: invoice.clientName,
      amount: Number(invoice.amount),
      currency: invoice.currency,
      type: "SUBSCRIPTION",
      invoiceId: invoice.id,
      description: `${invoice.serviceName} (Facture ${invoice.invoiceNumber})`,
      returnUrl: `${appUrl}/success?invoice_id=${encodeURIComponent(invoice.id)}`,
      cancelUrl: `${appUrl}/portal`,
      webhookUrl: invoice.contract?.webhookUrl || null,
      metadata: {
        invoiceNumber: invoice.invoiceNumber,
        contractNumber: invoice.contract?.contractNumber || null,
      },
      expiresInSeconds: 7 * 24 * 3600,
    });

    return NextResponse.redirect(checkoutUrl);
  } catch (err) {
    console.error("[GET /pay/[invoiceRef]] Error:", err);
    return NextResponse.redirect(`${appUrl}/portal`);
  }
}
