import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { capturePayPalOrder } from "@/lib/paypal";
import {
  buildStandardTransactionWebhookData,
  completeTransactionAtomically,
  dispatchWebhookToSatellite,
} from "@/lib/webhook-dispatcher";
import { settleInvoicePayment } from "@/lib/recurring";

export async function POST(req: NextRequest) {
  try {
    const { orderId, provider = "PAYPAL" } = await req.json();

    if (!orderId) {
      return NextResponse.json({ error: "orderId requis" }, { status: 400 });
    }

    if (provider === "PAYPAL") {
      // 1. Capture order on PayPal if not yet captured
      const captureResult = await capturePayPalOrder(orderId).catch((err) => {
        console.warn("[Checkout Capture] PayPal capture warning:", err.message);
        return {
          id: orderId,
          status: "ALREADY_HANDLED",
          captureId: undefined,
          capturedAmount: undefined,
          capturedCurrency: undefined,
          providerFee: null,
        };
      });

      // 2. Locate matching transaction
      const transaction = await prisma.transaction.findFirst({
        where: { providerPaymentId: orderId },
      });

      if (transaction) {
        const { alreadyCompleted, transaction: updated } =
          await completeTransactionAtomically({
            transactionId: transaction.id,
            extraPayhubMeta: {
              paypalOrderId: orderId,
              ...(captureResult.captureId ? { captureId: captureResult.captureId } : {}),
            },
          });

        if (!alreadyCompleted && updated) {
          // Settle recurring invoice if linked
          if (updated.invoiceId) {
            await settleInvoicePayment({
              invoiceId: updated.invoiceId,
              provider: "PAYPAL",
              transactionId: updated.id,
            }).catch((err) =>
              console.error("[Checkout Capture] Settle invoice error:", err)
            );
          }

          const collectedAmount =
            captureResult.capturedAmount !== undefined &&
            captureResult.capturedCurrency?.toUpperCase() === updated.currency.toUpperCase()
              ? captureResult.capturedAmount
              : Number(updated.amount);

          // 3. Dispatch webhook to satellite with 100% preserved metadata
          await dispatchWebhookToSatellite({
            eventType: "payment.completed",
            sourceSite: updated.sourceSite,
            targetWebhookUrl: updated.webhookUrl || null,
            data: buildStandardTransactionWebhookData(updated, {
              amount: collectedAmount,
              paymentMethod: "PAYPAL",
              providerFee: captureResult.providerFee ?? null,
              status: "COMPLETED",
              providerDetails: {
                paypalOrderId: orderId,
                captureId: captureResult.captureId || null,
              },
            }),
          });
        }

        return NextResponse.json({
          success: true,
          status: "COMPLETED",
          transactionId: transaction.id,
        });
      }

      return NextResponse.json({ success: true, status: "COMPLETED" });
    }

    return NextResponse.json({ success: true });
  } catch (err: any) {
    console.error("[Checkout Capture] Error:", err);
    return NextResponse.json(
      { error: err.message || "Erreur de capture" },
      { status: 500 }
    );
  }
}
