import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  buildInvoiceCheckoutUrl,
  generateWhatsAppReminderUrl,
  NotificationMessageType,
  sendInvoiceLifecycleEmail,
} from "@/lib/recurring";
import { verifyAdminAuth } from "@/lib/auth";

const UI_COMM_TYPE_MAP: Record<string, NotificationMessageType> = {
  serviceStart: "SERVICE_START",
  renewalDue: "RENEWAL_DUE",
  gracePeriod: "GRACE_PERIOD",
  serviceSuspended: "SERVICE_SUSPENDED",
  paymentConfirmation: "PAYMENT_CONFIRMATION",
  SERVICE_START: "SERVICE_START",
  RENEWAL_DUE: "RENEWAL_DUE",
  GRACE_PERIOD: "GRACE_PERIOD",
  SERVICE_SUSPENDED: "SERVICE_SUSPENDED",
  PAYMENT_CONFIRMATION: "PAYMENT_CONFIRMATION",
};

export async function POST(req: NextRequest) {
  try {
    if (!verifyAdminAuth(req)) {
      return NextResponse.json(
        { error: "Accès refusé. Clé d'administration requise." },
        { status: 401 }
      );
    }

    const body = await req.json();
    const {
      invoiceId,
      channel = "WHATSAPP",
      messageType,
    } = body as {
      invoiceId: string;
      channel?: "WHATSAPP" | "EMAIL";
      messageType?: string;
    };

    if (!invoiceId) {
      return NextResponse.json({ error: "invoiceId requis" }, { status: 400 });
    }

    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: { contract: true },
    });

    if (!invoice) {
      return NextResponse.json({ error: "Facture introuvable" }, { status: 404 });
    }

    const paymentUrl = buildInvoiceCheckoutUrl({
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      clientEmail: invoice.clientEmail,
      clientName: invoice.clientName,
      amount: Number(invoice.amount),
      currency: invoice.currency,
      sourceSite: invoice.sourceSite,
      serviceName: invoice.serviceName,
    });

    if (channel === "WHATSAPP") {
      if (!invoice.clientPhone) {
        return NextResponse.json(
          { error: "Numéro de téléphone manquant pour ce client." },
          { status: 400 }
        );
      }

      const whatsappUrl = generateWhatsAppReminderUrl({
        clientName: invoice.clientName,
        clientPhone: invoice.clientPhone,
        serviceName: invoice.serviceName,
        sourceSite: invoice.sourceSite,
        amount: Number(invoice.amount),
        currency: invoice.currency,
        dueDate: invoice.dueDate,
        invoiceNumber: invoice.invoiceNumber,
        paymentUrl,
        isGracePeriod: invoice.status === "OVERDUE",
      });

      await prisma.invoice.update({
        where: { id: invoice.id },
        data: {
          whatsappClickCount: { increment: 1 },
          lastReminderAt: new Date(),
        },
      });

      return NextResponse.json({
        success: true,
        channel: "WHATSAPP",
        whatsappUrl,
        invoiceNumber: invoice.invoiceNumber,
      });
    }

    if (channel === "EMAIL") {
      const resolvedType: NotificationMessageType =
        (messageType && UI_COMM_TYPE_MAP[messageType]) ||
        (invoice.status === "PAID"
          ? "PAYMENT_CONFIRMATION"
          : invoice.contract?.status === "GRACE_PERIOD"
          ? "GRACE_PERIOD"
          : invoice.contract?.status === "SUSPENDED"
          ? "SERVICE_SUSPENDED"
          : "RENEWAL_DUE");

      const dueForDisplay =
        resolvedType === "PAYMENT_CONFIRMATION"
          ? invoice.contract?.nextDueDate || invoice.dueDate
          : invoice.dueDate;

      const emailResult = await sendInvoiceLifecycleEmail({
        invoiceId: invoice.id,
        messageType: resolvedType,
        dueDateForDisplay: dueForDisplay,
        provider: invoice.paymentProvider,
      });

      if (!emailResult.sent) {
        return NextResponse.json(
          {
            success: false,
            error: emailResult.error || "Échec de l'envoi d'email.",
            notConfigured: emailResult.notConfigured,
          },
          { status: emailResult.notConfigured ? 503 : 502 }
        );
      }

      const transportLabel =
        emailResult.transportUsed === "PRIMARY_SMTP"
          ? "Serveur Principal (mail.bittonik.com)"
          : "Gmail SMTP (Fallback automatique)";

      return NextResponse.json({
        success: true,
        channel: "EMAIL",
        transportUsed: emailResult.transportUsed,
        message: `Email envoyé avec succès à ${invoice.clientEmail} via ${transportLabel}.`,
      });
    }

    return NextResponse.json({ error: "Canal non supporté" }, { status: 400 });
  } catch (error: any) {
    console.error("[API recurring/reminders] Error:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
