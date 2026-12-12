import { NextRequest, NextResponse } from "next/server";
import { isStripeConfigured, stripe } from "@/lib/stripe";
import { prisma } from "@/lib/prisma";
import {
  buildStandardTransactionWebhookData,
  completeTransactionAtomically,
  dispatchWebhookToSatellite,
} from "@/lib/webhook-dispatcher";
import { SubscriptionStatus } from "@/lib/types";
import { settleInvoicePayment } from "@/lib/recurring";
import Stripe from "stripe";

/**
 * Resolves a Pay-Hub Transaction from a Stripe Charge or PaymentIntent
 * using metadata.transactionId or fallback Checkout Session lookup.
 */
async function locateStripeTransaction(opts: {
  transactionId?: string | null;
  paymentIntentId?: string | null;
  stripeSessionId?: string | null;
}) {
  if (opts.transactionId) {
    const byId = await prisma.transaction.findUnique({
      where: { id: opts.transactionId },
    });
    if (byId) return byId;
  }

  if (opts.stripeSessionId) {
    const bySession = await prisma.transaction.findFirst({
      where: { providerPaymentId: opts.stripeSessionId },
    });
    if (bySession) return bySession;
  }

  if (opts.paymentIntentId && isStripeConfigured()) {
    try {
      const sessions = await stripe.checkout.sessions.list({
        payment_intent: opts.paymentIntentId,
        limit: 1,
      });
      const matchedSession = sessions.data?.[0];
      if (matchedSession) {
        if (matchedSession.metadata?.transactionId) {
          const tx = await prisma.transaction.findUnique({
            where: { id: matchedSession.metadata.transactionId },
          });
          if (tx) return tx;
        }
        const bySession = await prisma.transaction.findFirst({
          where: { providerPaymentId: matchedSession.id },
        });
        if (bySession) return bySession;
      }
    } catch (err) {
      console.warn("[Stripe Webhook] Fallback checkout.sessions.list warning:", err);
    }
  }

  return null;
}

/**
 * Safely retrieves exact Stripe processing fee (in major currency unit, e.g. USD) if available.
 */
async function fetchStripeFeeForPaymentIntent(paymentIntentId?: string | null): Promise<{
  fee: number | null;
  chargeId?: string;
}> {
  if (!paymentIntentId || !isStripeConfigured()) {
    return { fee: null };
  }
  try {
    const pi = await stripe.paymentIntents.retrieve(paymentIntentId, {
      expand: ["latest_charge.balance_transaction"],
    });
    const latestCharge = pi.latest_charge as Stripe.Charge | null;
    const balanceTx = latestCharge?.balance_transaction as Stripe.BalanceTransaction | null;
    if (balanceTx && typeof balanceTx.fee === "number") {
      return {
        fee: Number((balanceTx.fee / 100).toFixed(2)),
        chargeId: latestCharge?.id,
      };
    }
    return { fee: null, chargeId: latestCharge?.id };
  } catch {
    return { fee: null };
  }
}

export async function POST(req: NextRequest) {
  const bodyText = await req.text();
  const sig = req.headers.get("stripe-signature");
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  let event: Stripe.Event;

  try {
    if (webhookSecret && !webhookSecret.includes("placeholder") && !webhookSecret.includes("...") && sig) {
      event = stripe.webhooks.constructEvent(bodyText, sig, webhookSecret);
    } else {
      console.warn("[Stripe Webhook] Warning: Verifying signature skipped (missing secret or sig)");
      event = JSON.parse(bodyText) as Stripe.Event;
    }
  } catch (err: any) {
    console.error(`[Stripe Webhook] Signature verification failed: ${err.message}`);
    return NextResponse.json({ error: `Webhook Error: ${err.message}` }, { status: 400 });
  }

  // Record inbound webhook event
  await prisma.webhookEvent
    .create({
      data: {
        direction: "INBOUND",
        provider: "STRIPE",
        eventType: event.type,
        payload: event as any,
        status: "DELIVERED",
        attempts: 1,
      },
    })
    .catch((e) => console.error("[Stripe Webhook] Failed to log event:", e));

  try {
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;
        const metadata = session.metadata || {};
        const sourceSite = metadata.sourceSite || "BITTONIK";
        const satelliteUserId = metadata.satelliteUserId;
        const transactionId = metadata.transactionId;
        const directWebhookUrl = metadata.webhookUrl || null;
        const type =
          metadata.type || (session.mode === "subscription" ? "SUBSCRIPTION" : "ONE_TIME");
        const planId = metadata.planId || "";

        const stripeCustomerId =
          typeof session.customer === "string"
            ? session.customer
            : session.customer?.id || null;

        const paymentIntentId =
          typeof session.payment_intent === "string"
            ? session.payment_intent
            : session.payment_intent?.id || null;

        // Update customer with Stripe Customer ID
        if (satelliteUserId) {
          await prisma.customer.upsert({
            where: {
              satelliteUserId_sourceSite: {
                satelliteUserId,
                sourceSite,
              },
            },
            update: {
              stripeCustomerId: stripeCustomerId || undefined,
            },
            create: {
              satelliteUserId,
              sourceSite,
              email: session.customer_details?.email || "unknown@bittonik.com",
              name: session.customer_details?.name || null,
              stripeCustomerId: stripeCustomerId || undefined,
            },
          });
        }

        const { fee: providerFee, chargeId } =
          await fetchStripeFeeForPaymentIntent(paymentIntentId);

        // Atomically complete transaction (idempotent against Stripe webhook retries)
        let updatedTransaction = null;
        let alreadyCompleted = false;

        if (transactionId) {
          const completion = await completeTransactionAtomically({
            transactionId,
            providerPaymentId: session.id,
            extraPayhubMeta: {
              stripeSessionId: session.id,
              ...(paymentIntentId ? { paymentIntentId } : {}),
              ...(chargeId ? { chargeId } : {}),
            },
          });
          updatedTransaction = completion.transaction;
          alreadyCompleted = completion.alreadyCompleted;
        }

        if (alreadyCompleted) {
          return NextResponse.json({ received: true, duplicate: true });
        }

        // If transaction is linked to an invoice, settle recurring invoice payment
        const invoiceId = metadata.invoiceId || updatedTransaction?.invoiceId || null;
        if (invoiceId) {
          await settleInvoicePayment({
            invoiceId,
            provider: "STRIPE",
            transactionId: updatedTransaction?.id || session.id,
          }).catch((err) => console.error("[Stripe Webhook] Settle invoice error:", err));
        }

        const effectiveWebhookUrl =
          directWebhookUrl || updatedTransaction?.webhookUrl || null;

        // Handle subscription creation
        if (session.mode === "subscription" && session.subscription && isStripeConfigured()) {
          const subId =
            typeof session.subscription === "string"
              ? session.subscription
              : session.subscription.id;

          const stripeSub = await stripe.subscriptions.retrieve(subId);
          const customer = await prisma.customer.findUnique({
            where: {
              satelliteUserId_sourceSite: {
                satelliteUserId: satelliteUserId || "",
                sourceSite,
              },
            },
          });

          if (customer) {
            await prisma.subscription.upsert({
              where: { providerSubscriptionId: subId },
              update: {
                status: (stripeSub.status.toUpperCase() as SubscriptionStatus) || "ACTIVE",
                currentPeriodStart: new Date(stripeSub.current_period_start * 1000),
                currentPeriodEnd: new Date(stripeSub.current_period_end * 1000),
                cancelAtPeriodEnd: stripeSub.cancel_at_period_end,
                planId: planId || "PRO",
                webhookUrl: effectiveWebhookUrl,
              },
              create: {
                customerId: customer.id,
                sourceSite,
                planId: planId || "PRO",
                provider: "STRIPE",
                providerSubscriptionId: subId,
                status: (stripeSub.status.toUpperCase() as SubscriptionStatus) || "ACTIVE",
                currentPeriodStart: new Date(stripeSub.current_period_start * 1000),
                currentPeriodEnd: new Date(stripeSub.current_period_end * 1000),
                cancelAtPeriodEnd: stripeSub.cancel_at_period_end,
                webhookUrl: effectiveWebhookUrl,
              },
            });
          }
        }

        const stripeAmount = (session.amount_total || 0) / 100;
        const stripeCurrency = session.currency?.toUpperCase() || "USD";

        const webhookData = updatedTransaction
          ? buildStandardTransactionWebhookData(updatedTransaction, {
              amount:
                updatedTransaction.currency.toUpperCase() === stripeCurrency && stripeAmount > 0
                  ? stripeAmount
                  : Number(updatedTransaction.amount),
              paymentMethod: "STRIPE",
              providerFee,
              status: "COMPLETED",
              planId: planId || undefined,
              providerDetails: {
                stripeSessionId: session.id,
                stripeCustomerId,
                paymentIntentId,
              },
            })
          : {
              transactionId: session.id,
              satelliteUserId,
              amount: stripeAmount,
              currency: stripeCurrency,
              paymentMethod: "STRIPE",
              provider: "STRIPE",
              providerFee,
              status: "COMPLETED",
              type: type as any,
              planId,
              metadata: {},
              providerDetails: {
                stripeSessionId: session.id,
                stripeCustomerId,
              },
            };

        await dispatchWebhookToSatellite({
          eventType:
            type === "SUBSCRIPTION" ? "subscription.created" : "payment.completed",
          sourceSite: updatedTransaction?.sourceSite || sourceSite,
          targetWebhookUrl: effectiveWebhookUrl,
          data: webhookData,
        });

        break;
      }

      case "charge.refunded": {
        const charge = event.data.object as Stripe.Charge;
        const paymentIntentId =
          typeof charge.payment_intent === "string"
            ? charge.payment_intent
            : charge.payment_intent?.id || null;

        const transaction = await locateStripeTransaction({
          transactionId: charge.metadata?.transactionId || null,
          paymentIntentId,
        });

        if (transaction) {
          const updated = await prisma.transaction.update({
            where: { id: transaction.id },
            data: { status: "REFUNDED" },
          });

          const refundedStripeUnits =
            (charge.amount_refunded || charge.amount || 0) / 100;
          const chargeCurrency = (charge.currency || "USD").toUpperCase();
          const refundId = charge.refunds?.data?.[0]?.id || charge.id;
          const refundReason = charge.refunds?.data?.[0]?.reason || "requested_by_customer";

          const canonicalRefundAmount =
            updated.currency.toUpperCase() === chargeCurrency
              ? refundedStripeUnits
              : Number(updated.amount);

          await dispatchWebhookToSatellite({
            eventType: "payment.refunded",
            sourceSite: updated.sourceSite,
            targetWebhookUrl: updated.webhookUrl || null,
            data: buildStandardTransactionWebhookData(updated, {
              amount: canonicalRefundAmount,
              paymentMethod: "STRIPE",
              status: "REFUNDED",
              refundId,
              reason: refundReason,
              providerDetails: {
                chargeId: charge.id,
                paymentIntentId,
                refundedAmountSettled: refundedStripeUnits,
                settledCurrency: chargeCurrency,
              },
            }),
          });
        }
        break;
      }

      case "charge.dispute.created":
      case "charge.dispute.funds_withdrawn": {
        const dispute = event.data.object as Stripe.Dispute;
        const chargeId =
          typeof dispute.charge === "string" ? dispute.charge : dispute.charge?.id || null;
        const paymentIntentId =
          typeof dispute.payment_intent === "string"
            ? dispute.payment_intent
            : dispute.payment_intent?.id || null;

        let txIdFromCharge = dispute.metadata?.transactionId || null;
        if (!txIdFromCharge && chargeId && isStripeConfigured()) {
          try {
            const ch = await stripe.charges.retrieve(chargeId);
            txIdFromCharge = ch.metadata?.transactionId || null;
          } catch {
            // ignore
          }
        }

        const transaction = await locateStripeTransaction({
          transactionId: txIdFromCharge,
          paymentIntentId,
        });

        if (transaction) {
          const disputedUnits = (dispute.amount || 0) / 100;
          const disputeCurrency = (dispute.currency || "USD").toUpperCase();

          await dispatchWebhookToSatellite({
            eventType: "payment.disputed",
            sourceSite: transaction.sourceSite,
            targetWebhookUrl: transaction.webhookUrl || null,
            data: buildStandardTransactionWebhookData(transaction, {
              amount:
                transaction.currency.toUpperCase() === disputeCurrency && disputedUnits > 0
                  ? disputedUnits
                  : Number(transaction.amount),
              paymentMethod: "STRIPE",
              status: "DISPUTED",
              disputeId: dispute.id,
              disputeStatus: dispute.status,
              reason: dispute.reason || "dispute",
              providerDetails: {
                chargeId,
                paymentIntentId,
                disputeId: dispute.id,
                disputedAmountSettled: disputedUnits,
                settledCurrency: disputeCurrency,
              },
            }),
          });
        }
        break;
      }

      case "customer.subscription.updated":
      case "customer.subscription.deleted": {
        const sub = event.data.object as Stripe.Subscription;
        const status = (sub.status.toUpperCase() as SubscriptionStatus) || "CANCELED";

        const existingSub = await prisma.subscription.findUnique({
          where: { providerSubscriptionId: sub.id },
          include: { customer: true },
        });

        if (existingSub) {
          await prisma.subscription.update({
            where: { id: existingSub.id },
            data: {
              status,
              currentPeriodStart: new Date(sub.current_period_start * 1000),
              currentPeriodEnd: new Date(sub.current_period_end * 1000),
              cancelAtPeriodEnd: sub.cancel_at_period_end,
            },
          });

          await dispatchWebhookToSatellite({
            eventType:
              event.type === "customer.subscription.deleted"
                ? "subscription.canceled"
                : "subscription.updated",
            sourceSite: existingSub.sourceSite,
            targetWebhookUrl: existingSub.webhookUrl || null,
            data: {
              satelliteUserId: existingSub.customer.satelliteUserId,
              status,
              provider: "STRIPE",
              paymentMethod: "STRIPE",
              planId: existingSub.planId,
              metadata: {
                stripeSubscriptionId: sub.id,
                cancelAtPeriodEnd: sub.cancel_at_period_end,
              },
            },
          });
        }
        break;
      }

      case "transfer.created": {
        const transfer = event.data.object as Stripe.Transfer;
        const payoutId = transfer.metadata?.payoutId;

        if (payoutId) {
          await prisma.payout.update({
            where: { id: payoutId },
            data: {
              status: "SUCCEEDED",
              providerPayoutId: transfer.id,
            },
          });
        }
        break;
      }

      default:
        break;
    }

    return NextResponse.json({ received: true });
  } catch (err: any) {
    console.error(`[Stripe Webhook] Processing failed: ${err.message}`);
    return NextResponse.json({ error: "Webhook processing error" }, { status: 500 });
  }
}
