import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyBazikWebhookSignature } from "@/lib/bazik";
import {
  buildStandardTransactionWebhookData,
  completeTransactionAtomically,
  dispatchWebhookToSatellite,
} from "@/lib/webhook-dispatcher";
import { settleInvoicePayment } from "@/lib/recurring";

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    const signature =
      req.headers.get("x-bazik-signature") ||
      req.headers.get("X-Bazik-Signature");

    // Verify signature if secret is set and header present
    const secret = process.env.BAZIK_WEBHOOK_SECRET;
    if (secret && signature) {
      const isValid = verifyBazikWebhookSignature(rawBody, signature, secret);
      if (!isValid) {
        console.warn("[Bazik Webhook] Invalid signature rejected.");
        return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
      }
    }

    let payload: any = {};
    try {
      payload = JSON.parse(rawBody);
    } catch {
      payload = {};
    }

    // Log inbound webhook event
    await prisma.webhookEvent
      .create({
        data: {
          direction: "INBOUND",
          provider: "MONCASH",
          eventType: payload.event || payload.type || "bazik.payment",
          payload,
          status: "DELIVERED",
          attempts: 1,
        },
      })
      .catch((e) => console.error("[Bazik Webhook] Failed to log event:", e));

    const orderId =
      payload.referenceId ||
      payload.reference_id ||
      payload.orderId ||
      payload.order_id ||
      payload.data?.referenceId ||
      payload.data?.orderId ||
      payload.data?.order_id ||
      payload.transactionId ||
      payload.id;

    const statusStr = String(
      payload.status || payload.data?.status || payload.state || ""
    ).toUpperCase();

    const eventName = String(payload.event || payload.type || "").toLowerCase();

    const isRefund =
      statusStr === "REFUNDED" ||
      eventName === "payment.refunded" ||
      eventName === "transaction.refunded";

    const isDispute =
      statusStr === "DISPUTED" ||
      statusStr === "CHARGEBACK" ||
      eventName === "payment.disputed";

    const isSuccess =
      !isRefund &&
      !isDispute &&
      (statusStr === "COMPLETED" ||
        statusStr === "SUCCESS" ||
        statusStr === "SUCCESSFUL" ||
        statusStr === "PAID" ||
        eventName === "payment.succeeded" ||
        eventName === "payment.completed");

    if (!orderId) {
      return NextResponse.json({ received: true, note: "No orderId" });
    }

    // Extract optional fee reported by Bazik if present
    const rawFee =
      payload.fee ?? payload.commission ?? payload.data?.fee ?? payload.data?.commission;
    const providerFee =
      rawFee !== undefined && rawFee !== null && Number.isFinite(Number(rawFee))
        ? Number(rawFee)
        : null;

    // Locate matching Transaction
    const transaction = await prisma.transaction.findFirst({
      where: {
        OR: [
          { id: orderId },
          { id: payload.referenceId || "" },
          { providerPaymentId: orderId },
          { providerPaymentId: payload.orderId || "" },
          { id: payload.data?.transactionId || "" },
        ],
      },
    });

    if (transaction) {
      if (isRefund) {
        const updated = await prisma.transaction.update({
          where: { id: transaction.id },
          data: { status: "REFUNDED" },
        });

        await dispatchWebhookToSatellite({
          eventType: "payment.refunded",
          sourceSite: updated.sourceSite,
          targetWebhookUrl: updated.webhookUrl || null,
          data: buildStandardTransactionWebhookData(updated, {
            paymentMethod: "MONCASH",
            providerFee,
            status: "REFUNDED",
            refundId: String(payload.refundId || payload.id || orderId),
            reason: payload.reason || "moncash_refund",
            providerDetails: {
              bazikOrderId: orderId,
              processor: "BAZIK",
            },
          }),
        });
      } else if (isDispute) {
        await dispatchWebhookToSatellite({
          eventType: "payment.disputed",
          sourceSite: transaction.sourceSite,
          targetWebhookUrl: transaction.webhookUrl || null,
          data: buildStandardTransactionWebhookData(transaction, {
            paymentMethod: "MONCASH",
            providerFee,
            status: "DISPUTED",
            disputeId: String(payload.disputeId || payload.id || orderId),
            reason: payload.reason || "moncash_dispute",
            providerDetails: {
              bazikOrderId: orderId,
              processor: "BAZIK",
            },
          }),
        });
      } else if (isSuccess) {
        const { alreadyCompleted, transaction: updated } =
          await completeTransactionAtomically({
            transactionId: transaction.id,
            extraPayhubMeta: {
              bazikOrderId: orderId,
              processor: "BAZIK",
            },
          });

        if (!alreadyCompleted && updated) {
          if (updated.invoiceId) {
            await settleInvoicePayment({
              invoiceId: updated.invoiceId,
              provider: "MONCASH",
              transactionId: updated.id,
              notes: "Règlement MonCash via Bazik Gateway",
            }).catch((err) =>
              console.error("[Bazik Webhook] Settle invoice error:", err)
            );
          }

          const rawGdes = Number(payload.gdes ?? payload.amount ?? payload.data?.amount);
          const verifiedAmount =
            updated.currency.toUpperCase() === "HTG" &&
            Number.isFinite(rawGdes) &&
            rawGdes > 0
              ? rawGdes
              : Number(updated.amount);

          await dispatchWebhookToSatellite({
            eventType: "payment.completed",
            sourceSite: updated.sourceSite,
            targetWebhookUrl: updated.webhookUrl || null,
            data: buildStandardTransactionWebhookData(updated, {
              amount: verifiedAmount,
              paymentMethod: "MONCASH",
              providerFee,
              status: "COMPLETED",
              providerDetails: {
                bazikOrderId: orderId,
                processor: "BAZIK",
              },
            }),
          });
        }
      } else {
        // Failed payment (only transition if not already COMPLETED)
        if (transaction.status !== "COMPLETED" && transaction.status !== "FAILED") {
          const updated = await prisma.transaction.update({
            where: { id: transaction.id },
            data: { status: "FAILED" },
          });

          await dispatchWebhookToSatellite({
            eventType: "payment.failed",
            sourceSite: updated.sourceSite,
            targetWebhookUrl: updated.webhookUrl || null,
            data: buildStandardTransactionWebhookData(updated, {
              paymentMethod: "MONCASH",
              providerFee,
              status: "FAILED",
              reason: payload.message || payload.error || "moncash_payment_failed",
              providerDetails: {
                bazikOrderId: orderId,
                processor: "BAZIK",
              },
            }),
          });
        }
      }
    }

    return NextResponse.json({ received: true });
  } catch (error: any) {
    console.error("[Bazik Webhook] Error:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
