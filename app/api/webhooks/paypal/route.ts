import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { capturePayPalOrder } from "@/lib/paypal";
import {
  buildStandardTransactionWebhookData,
  completeTransactionAtomically,
  dispatchWebhookToSatellite,
} from "@/lib/webhook-dispatcher";
import { settleInvoicePayment } from "@/lib/recurring";

async function findPayPalTransaction(opts: {
  orderId?: string | null;
  customId?: string | null;
}) {
  const orClauses: any[] = [];
  if (opts.orderId) orClauses.push({ providerPaymentId: opts.orderId });
  if (opts.customId) orClauses.push({ id: opts.customId });

  if (orClauses.length === 0) return null;
  return await prisma.transaction.findFirst({
    where: { OR: orClauses },
  });
}

export async function POST(req: NextRequest) {
  try {
    const event = await req.json();

    // Log inbound event
    await prisma.webhookEvent
      .create({
        data: {
          direction: "INBOUND",
          provider: "PAYPAL",
          eventType: event.event_type || "UNKNOWN",
          payload: event,
          status: "DELIVERED",
          attempts: 1,
        },
      })
      .catch((e) => console.error("[PayPal Webhook] Failed to log event:", e));

    const eventType = event.event_type;
    const resource = event.resource || {};

    switch (eventType) {
      case "CHECKOUT.ORDER.APPROVED": {
        const orderId = resource.id;
        const customId = resource.purchase_units?.[0]?.custom_id || null;
        const captureResult = await capturePayPalOrder(orderId);

        const transaction = await findPayPalTransaction({ orderId, customId });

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
            if (updated.invoiceId) {
              await settleInvoicePayment({
                invoiceId: updated.invoiceId,
                provider: "PAYPAL",
                transactionId: updated.id,
              }).catch((err) =>
                console.error("[PayPal Webhook] Settle invoice error:", err)
              );
            }

            await dispatchWebhookToSatellite({
              eventType: "payment.completed",
              sourceSite: updated.sourceSite,
              targetWebhookUrl: updated.webhookUrl || null,
              data: buildStandardTransactionWebhookData(updated, {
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
        }
        break;
      }

      case "PAYMENT.CAPTURE.COMPLETED": {
        const customId = resource.custom_id || null;
        const orderId = resource.supplementary_data?.related_ids?.order_id || null;
        const rawFee = resource.seller_receivable_breakdown?.paypal_fee?.value;
        const providerFee =
          rawFee !== undefined && rawFee !== null && Number.isFinite(Number(rawFee))
            ? Number(rawFee)
            : null;

        const transaction = await findPayPalTransaction({ orderId, customId });

        if (transaction) {
          const { alreadyCompleted, transaction: updated } =
            await completeTransactionAtomically({
              transactionId: transaction.id,
              extraPayhubMeta: {
                ...(orderId ? { paypalOrderId: orderId } : {}),
                ...(resource.id ? { captureId: resource.id } : {}),
              },
            });

          if (!alreadyCompleted && updated) {
            if (updated.invoiceId) {
              await settleInvoicePayment({
                invoiceId: updated.invoiceId,
                provider: "PAYPAL",
                transactionId: updated.id,
              }).catch((err) =>
                console.error("[PayPal Webhook] Settle invoice error:", err)
              );
            }

            await dispatchWebhookToSatellite({
              eventType: "payment.completed",
              sourceSite: updated.sourceSite,
              targetWebhookUrl: updated.webhookUrl || null,
              data: buildStandardTransactionWebhookData(updated, {
                paymentMethod: "PAYPAL",
                providerFee,
                status: "COMPLETED",
                providerDetails: {
                  paypalOrderId: orderId,
                  captureId: resource.id || null,
                },
              }),
            });
          }
        }
        break;
      }

      case "PAYMENT.CAPTURE.REFUNDED":
      case "PAYMENT.SALE.REFUNDED": {
        const customId = resource.custom_id || null;
        const orderId = resource.supplementary_data?.related_ids?.order_id || null;

        const transaction = await findPayPalTransaction({ orderId, customId });

        if (transaction) {
          const updated = await prisma.transaction.update({
            where: { id: transaction.id },
            data: { status: "REFUNDED" },
          });

          const refundedVal = Number(resource.amount?.value);
          const refundedCurrency = (resource.amount?.currency_code || "USD").toUpperCase();
          const canonicalRefundAmt =
            Number.isFinite(refundedVal) &&
            updated.currency.toUpperCase() === refundedCurrency
              ? refundedVal
              : Number(updated.amount);

          await dispatchWebhookToSatellite({
            eventType: "payment.refunded",
            sourceSite: updated.sourceSite,
            targetWebhookUrl: updated.webhookUrl || null,
            data: buildStandardTransactionWebhookData(updated, {
              amount: canonicalRefundAmt,
              paymentMethod: "PAYPAL",
              status: "REFUNDED",
              refundId: resource.id,
              reason: resource.note_to_payer || "paypal_refund",
              providerDetails: {
                paypalRefundId: resource.id,
                paypalOrderId: orderId,
                refundedAmountSettled: Number.isFinite(refundedVal) ? refundedVal : undefined,
                settledCurrency: refundedCurrency,
              },
            }),
          });
        }
        break;
      }

      case "CUSTOMER.DISPUTE.CREATED":
      case "CUSTOMER.DISPUTE.UPDATED": {
        const disputedTx = resource.disputed_transactions?.[0] || {};
        const customId = disputedTx.custom || null;
        const orderId = disputedTx.order_id || null;

        const transaction = await findPayPalTransaction({ orderId, customId });

        if (transaction && eventType === "CUSTOMER.DISPUTE.CREATED") {
          const disputedVal = Number(resource.dispute_amount?.value);
          const disputedCurr = (
            resource.dispute_amount?.currency_code || "USD"
          ).toUpperCase();

          await dispatchWebhookToSatellite({
            eventType: "payment.disputed",
            sourceSite: transaction.sourceSite,
            targetWebhookUrl: transaction.webhookUrl || null,
            data: buildStandardTransactionWebhookData(transaction, {
              amount:
                Number.isFinite(disputedVal) &&
                transaction.currency.toUpperCase() === disputedCurr
                  ? disputedVal
                  : Number(transaction.amount),
              paymentMethod: "PAYPAL",
              status: "DISPUTED",
              disputeId: resource.dispute_id,
              disputeStatus: resource.status,
              reason: resource.reason || "paypal_dispute",
              providerDetails: {
                disputeId: resource.dispute_id,
                sellerTransactionId: disputedTx.seller_transaction_id || null,
              },
            }),
          });
        }
        break;
      }

      case "PAYMENT.PAYOUTSBATCH.SUCCESS":
      case "PAYMENT.PAYOUTS-ITEM.SUCCEEDED": {
        const payoutBatchId =
          resource.payout_batch_id || resource.batch_header?.payout_batch_id;

        if (payoutBatchId) {
          const payout = await prisma.payout.findFirst({
            where: { providerPayoutId: payoutBatchId },
          });

          if (payout && payout.status !== "SUCCEEDED") {
            await prisma.payout.update({
              where: { id: payout.id },
              data: { status: "SUCCEEDED" },
            });

            await dispatchWebhookToSatellite({
              eventType: "payout.succeeded",
              sourceSite: payout.sourceSite,
              data: {
                payoutId: payout.id,
                sellerId: payout.sellerId,
                amount: Number(payout.amount),
                currency: payout.currency,
                status: "SUCCEEDED",
                provider: "PAYPAL",
                paymentMethod: "PAYPAL",
                destination: payout.destination,
                metadata:
                  payout.metadata && typeof payout.metadata === "object"
                    ? (payout.metadata as Record<string, any>)
                    : {},
              },
            });
          }
        }
        break;
      }

      default:
        break;
    }

    return NextResponse.json({ received: true });
  } catch (err: any) {
    console.error("[PayPal Webhook] Error:", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
