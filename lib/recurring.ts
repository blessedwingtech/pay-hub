import { prisma } from "@/lib/prisma";
import {
  BillingCycle,
  RecurringContractStatus,
  PaymentProvider,
  resolveSatelliteConfig,
} from "@/lib/types";
import { dispatchWebhookToSatellite } from "@/lib/webhook-dispatcher";
import {
  getEmailConfig,
  renderBillingHtmlEmail,
  sendPayHubEmail,
} from "@/lib/mailer";

const CRON_STATE_KEY = "recurring_cron_state";
let isRenewalCheckRunning = false;

/**
 * Parses a "YYYY-MM-DD" date input at 12:00:00 UTC so timezone offsets (e.g. Haiti/EST UTC-5)
 * never shift the calendar day backward to the previous evening.
 */
export function parseCalendarDate(input: string | Date): Date {
  if (input instanceof Date) return input;
  const trimmed = String(input).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return new Date(`${trimmed}T12:00:00.000Z`);
  }
  return new Date(trimmed);
}

/**
 * Calculates the next due date based on the chosen billing cycle,
 * strictly preserving the contractual anchor day.
 */
export function calculateNextDueDate(
  currentDate: Date,
  cycle: BillingCycle,
  customDays?: number | null
): Date {
  const next = new Date(currentDate);

  switch (cycle) {
    case "WEEKLY":
      next.setDate(next.getDate() + 7);
      break;
    case "MONTHLY":
      next.setMonth(next.getMonth() + 1);
      break;
    case "QUARTERLY":
      next.setMonth(next.getMonth() + 3);
      break;
    case "SEMIANNUAL":
      next.setMonth(next.getMonth() + 6);
      break;
    case "YEARLY":
      next.setFullYear(next.getFullYear() + 1);
      break;
    case "CUSTOM_DAYS":
      next.setDate(next.getDate() + (customDays && customDays > 0 ? customDays : 30));
      break;
    default:
      next.setMonth(next.getMonth() + 1);
      break;
  }

  return next;
}

/**
 * Extracts `reminderDaysBefore` from contract metadata (defaults to global setting or 5 days).
 */
export function getContractReminderDaysBefore(
  contract: { metadata?: any } | null | undefined,
  fallbackDefault: number = 5
): number {
  const raw =
    contract?.metadata && typeof contract.metadata === "object"
      ? (contract.metadata as any).reminderDaysBefore
      : undefined;
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 60) {
    return Math.round(parsed);
  }
  return fallbackDefault;
}

/**
 * Cleans phone number for WhatsApp wa.me link.
 * Handles Haiti (+509), North America (+1), Europe, etc.
 */
export function cleanPhoneNumber(rawPhone: string): string {
  if (!rawPhone) return "";
  let digits = rawPhone.replace(/\D/g, "");

  // If local Haiti 8 digits (e.g. 37012345 or 48012345), prefix with 509
  if (
    digits.length === 8 &&
    (digits.startsWith("3") || digits.startsWith("4") || digits.startsWith("2"))
  ) {
    digits = "509" + digits;
  }

  // If starts with 00, replace with international
  if (digits.startsWith("00")) {
    digits = digits.slice(2);
  }

  return digits;
}

export type NotificationMessageType =
  | "SERVICE_START"
  | "RENEWAL_DUE"
  | "GRACE_PERIOD"
  | "SERVICE_SUSPENDED"
  | "PAYMENT_CONFIRMATION";

export interface ClientNotificationData {
  clientName: string;
  clientEmail?: string;
  clientPhone?: string;
  serviceName: string;
  sourceSite: string;
  amount: number | string;
  currency: string;
  startDate?: Date;
  dueDate: Date;
  gracePeriodDays?: number;
  invoiceNumber: string;
  paymentUrl: string;
  messageType?: NotificationMessageType;
  provider?: string | null;
}

/**
 * Builds formatted notification messages (WhatsApp text, Email subject, Email plain body, HTML email, mailto link).
 */
export function buildClientNotificationMessage(params: ClientNotificationData) {
  const config = resolveSatelliteConfig({ sourceSite: params.sourceSite });
  const siteName = config.displayName;
  const type: NotificationMessageType = params.messageType || "RENEWAL_DUE";
  const amountFormatted = `${Number(params.amount).toFixed(2)} ${params.currency}`;

  const formattedDueDate = new Intl.DateTimeFormat("fr-FR", {
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(new Date(params.dueDate));

  const formattedStartDate = params.startDate
    ? new Intl.DateTimeFormat("fr-FR", {
        day: "numeric",
        month: "long",
        year: "numeric",
      }).format(new Date(params.startDate))
    : formattedDueDate;

  let whatsappText = "";
  let emailSubject = "";
  let emailBody = "";
  let emailHtml = "";

  if (type === "SERVICE_START") {
    emailSubject = `[${params.sourceSite}] Activation de votre service ${params.serviceName} - Facture ${params.invoiceNumber}`;
    whatsappText =
      `*Bienvenue - Activation de Service*\n` +
      `*${siteName}*\n\n` +
      `Bonjour *${params.clientName}*,\n\n` +
      `Nous vous informons que votre service *${params.serviceName}* chez *${siteName}* a débuté le *${formattedStartDate}*.\n\n` +
      `• Service : *${params.serviceName}*\n` +
      `• Facture : *${params.invoiceNumber}*\n` +
      `• Montant : *${amountFormatted}*\n\n` +
      `Pour régler et valider votre première période en toute sécurité en 1 clic :\n` +
      `${params.paymentUrl}\n\n` +
      `_Modes de paiement acceptés : MonCash (Haïti HTG), Carte Bancaire, Apple Pay, Google Pay, PayPal._\n\n` +
      `Nous vous remercions pour votre confiance.\n` +
      `*L'équipe ${siteName}*`;

    emailBody =
      `Bonjour ${params.clientName},\n\n` +
      `Nous avons le plaisir de vous informer que votre service "${params.serviceName}" auprès de ${siteName} a débuté le ${formattedStartDate}.\n\n` +
      `DÉTAILS DU SERVICE & FACTURATION :\n` +
      `- Service : ${params.serviceName}\n` +
      `- Prestataire : ${siteName}\n` +
      `- Facture N° : ${params.invoiceNumber}\n` +
      `- Montant : ${amountFormatted}\n` +
      `- Date limite : ${formattedDueDate}\n\n` +
      `Pour procéder au règlement sécurisé en ligne, veuillez utiliser le lien suivant :\n` +
      `${params.paymentUrl}\n\n` +
      `Modes de paiement disponibles :\n` +
      `- MonCash (Haïti - Gourdes HTG)\n` +
      `- Carte Bancaire (Visa, Mastercard, Amex, Apple Pay, Google Pay)\n` +
      `- PayPal (Compte PayPal ou CB)\n\n` +
      `Nous restons à votre entière disposition pour tout renseignement ou assistance.\n\n` +
      `Bien cordialement,\n` +
      `L'équipe ${siteName}\n` +
      `Portail : https://pay.bittonik.com`;

    emailHtml = renderBillingHtmlEmail({
      sourceSite: params.sourceSite,
      badgeLabel: "Activation de Service",
      badgeColor: "#3b82f6",
      headline: `Bienvenue ! Votre service est prêt`,
      clientName: params.clientName,
      introParagraph: `Nous avons le plaisir de vous confirmer l'activation de votre service <strong>${params.serviceName}</strong> à compter du ${formattedStartDate}. Vous trouverez ci-dessous le récapitulatif de votre facture.`,
      serviceName: params.serviceName,
      invoiceNumber: params.invoiceNumber,
      amountFormatted,
      dateLabel: "Date d'échéance",
      dateValue: formattedDueDate,
      ctaLabel: "Régler ma facture en ligne →",
      ctaUrl: params.paymentUrl,
      footerNote:
        "Nous restons à votre entière disposition pour toute assistance technique ou administrative.",
    });
  } else if (type === "GRACE_PERIOD") {
    const graceDaysNote = params.gracePeriodDays
      ? ` (${params.gracePeriodDays} jour${params.gracePeriodDays > 1 ? "s" : ""} de tolérance)`
      : "";
    emailSubject = `[URGENT] Échéance dépassée - Période de grâce Facture ${params.invoiceNumber} (${params.serviceName})`;
    whatsappText =
      `*Rappel Urgent - Échéance Dépassée*\n` +
      `*${siteName}*\n\n` +
      `Bonjour *${params.clientName}*,\n\n` +
      `Votre facture *${params.invoiceNumber}* pour le service *${params.serviceName}* (${siteName}) était due le *${formattedDueDate}*.\n\n` +
      `• Montant : *${amountFormatted}*\n\n` +
      `Votre service est actuellement en *période de grâce*${graceDaysNote}. Afin d'éviter toute interruption technique, merci de régulariser votre règlement via ce lien sécurisé :\n` +
      `${params.paymentUrl}\n\n` +
      `_Paiement immédiat par MonCash, Carte Bancaire ou PayPal._\n\n` +
      `Si vous avez déjà effectué votre paiement, merci d'ignorer ce message.\n\n` +
      `*L'équipe ${siteName}*`;

    emailBody =
      `Bonjour ${params.clientName},\n\n` +
      `Votre facture ${params.invoiceNumber} concernant le service "${params.serviceName}" chez ${siteName} est arrivée à échéance le ${formattedDueDate}.\n\n` +
      `Votre service est actuellement maintenu en période de grâce${graceDaysNote}. Afin d'éviter toute suspension technique automatique, merci d'effectuer la régularisation en ligne dès que possible :\n\n` +
      `${params.paymentUrl}\n\n` +
      `- Montant dû : ${amountFormatted}\n` +
      `- Modes acceptés : MonCash (HTG), Carte Bancaire, Apple Pay, PayPal\n\n` +
      `Si votre virement ou règlement a déjà été effectué, veuillez ne pas tenir compte de ce rappel.\n\n` +
      `Cordialement,\n` +
      `L'équipe ${siteName}`;

    emailHtml = renderBillingHtmlEmail({
      sourceSite: params.sourceSite,
      badgeLabel: "Urgent • Période de Grâce",
      badgeColor: "#f59e0b",
      headline: "Action requise : Échéance dépassée",
      clientName: params.clientName,
      introParagraph: `Votre facture concernant le service <strong>${params.serviceName}</strong> est arrivée à échéance le <strong>${formattedDueDate}</strong>. Votre service demeure temporairement actif en période de grâce${graceDaysNote} afin de vous permettre de régulariser sans coupure.`,
      serviceName: params.serviceName,
      invoiceNumber: params.invoiceNumber,
      amountFormatted,
      dateLabel: "Échéance dépassée depuis le",
      dateValue: formattedDueDate,
      ctaLabel: "Régulariser maintenant en 1 clic →",
      ctaUrl: params.paymentUrl,
      footerNote:
        "Si votre règlement vient d'être effectué, merci de ne pas tenir compte de cet avis automatique.",
    });
  } else if (type === "SERVICE_SUSPENDED") {
    emailSubject = `[IMPORTANT] Suspension temporaire du service ${params.serviceName} - Facture ${params.invoiceNumber}`;
    whatsappText =
      `*Avis de Suspension Temporaire - ${siteName}*\n\n` +
      `Bonjour *${params.clientName}*,\n\n` +
      `La période de grâce concernant la facture *${params.invoiceNumber}* (${amountFormatted}) pour le service *${params.serviceName}* étant arrivée à terme, le service a été temporairement mis en pause.\n\n` +
      `Vous pouvez réactiver votre service *instantanément* en réglant votre facture via ce lien sécurisé :\n` +
      `${params.paymentUrl}\n\n` +
      `*L'équipe ${siteName}*`;

    emailBody =
      `Bonjour ${params.clientName},\n\n` +
      `Sauf erreur de notre part, nous n'avons pas reçu le règlement de la facture ${params.invoiceNumber} (${amountFormatted}) due le ${formattedDueDate} pour votre service "${params.serviceName}".\n\n` +
      `La période de grâce étant expirée, le service est temporairement suspendu.\n\n` +
      `RÉACTIVATION IMMÉDIATE :\n` +
      `Dès validation de votre paiement via le lien ci-dessous, votre service sera automatiquement réactivé :\n` +
      `${params.paymentUrl}\n\n` +
      `Cordialement,\n` +
      `L'équipe ${siteName}`;

    emailHtml = renderBillingHtmlEmail({
      sourceSite: params.sourceSite,
      badgeLabel: "Service Suspendu",
      badgeColor: "#ef4444",
      headline: "Suspension temporaire de votre service",
      clientName: params.clientName,
      introParagraph: `La période de grâce associée à votre facture <strong>${params.invoiceNumber}</strong> étant arrivée à expiration, le service <strong>${params.serviceName}</strong> a été temporairement mis en pause. Réglez en ligne ci-dessous pour déclencher sa <strong>réactivation automatique</strong>.`,
      serviceName: params.serviceName,
      invoiceNumber: params.invoiceNumber,
      amountFormatted,
      dateLabel: "Échéance initiale",
      dateValue: formattedDueDate,
      ctaLabel: "Régler et Réactiver mon service →",
      ctaUrl: params.paymentUrl,
    });
  } else if (type === "PAYMENT_CONFIRMATION") {
    const paymentMethodLabel =
      params.provider === "MONCASH"
        ? "MonCash (Digicel / Bazik)"
        : params.provider === "STRIPE"
        ? "Carte Bancaire (Stripe)"
        : params.provider === "PAYPAL"
        ? "PayPal"
        : "Règlement direct certifié BWT";

    emailSubject = `[${params.sourceSite}] Reçu de confirmation - Facture ${params.invoiceNumber} (${params.serviceName})`;
    whatsappText =
      `*Confirmation de Règlement - ${siteName}*\n\n` +
      `Bonjour *${params.clientName}*,\n\n` +
      `Nous vous confirmons la bonne réception de votre paiement pour le service *${params.serviceName}*.\n\n` +
      `• Facture : *${params.invoiceNumber}*\n` +
      `• Montant réglé : *${amountFormatted}*\n` +
      `• Mode : *${paymentMethodLabel}*\n` +
      `• Statut : *Réglé & Actif*\n` +
      `• Prochaine échéance : *${formattedDueDate}*\n\n` +
      `Votre abonnement est renouvelé avec succès sans aucune interruption.\n\n` +
      `Merci pour votre confiance et fidélité !\n` +
      `*L'équipe ${siteName}*`;

    emailBody =
      `Bonjour ${params.clientName},\n\n` +
      `Nous vous confirmons la bonne réception de votre règlement de ${amountFormatted} concernant le service "${params.serviceName}" auprès de ${siteName}.\n\n` +
      `RÉCAPITULATIF DU PAIEMENT :\n` +
      `- Service : ${params.serviceName}\n` +
      `- Facture N° : ${params.invoiceNumber}\n` +
      `- Montant réglé : ${amountFormatted}\n` +
      `- Mode de règlement : ${paymentMethodLabel}\n` +
      `- Statut du contrat : ACTIF\n` +
      `- Prochaine échéance : ${formattedDueDate}\n\n` +
      `Votre service est renouvelé avec succès et demeure pleinement opérationnel sans aucune coupure.\n\n` +
      `Nous vous remercions sincèrement pour votre confiance.\n\n` +
      `Bien cordialement,\n` +
      `L'équipe ${siteName}\n` +
      `Portail : https://pay.bittonik.com`;

    emailHtml = renderBillingHtmlEmail({
      sourceSite: params.sourceSite,
      badgeLabel: "Payé & Confirmé",
      badgeColor: "#10b981",
      headline: "Merci ! Votre règlement est confirmé",
      clientName: params.clientName,
      introParagraph: `Nous accusons bonne réception de votre paiement via <strong>${paymentMethodLabel}</strong>. Votre service <strong>${params.serviceName}</strong> est actif et prolongé sans interruption.`,
      serviceName: params.serviceName,
      invoiceNumber: params.invoiceNumber,
      amountFormatted,
      dateLabel: "Prochaine échéance",
      dateValue: formattedDueDate,
      footerNote:
        "Ce message tient lieu de reçu officiel de paiement électronique certifié par BitTonik Pay-Hub.",
    });
  } else {
    // RENEWAL_DUE (J - X advance reminder)
    emailSubject = `[${params.sourceSite}] Rappel d'échéance à venir - ${params.serviceName} (Facture ${params.invoiceNumber})`;
    whatsappText =
      `*Rappel de Renouvellement - ${siteName}*\n\n` +
      `Bonjour *${params.clientName}*,\n\n` +
      `Votre abonnement / service *${params.serviceName}* arrive à échéance le *${formattedDueDate}*.\n\n` +
      `• Facture : *${params.invoiceNumber}*\n` +
      `• Montant à régler : *${amountFormatted}*\n\n` +
      `Vous pouvez effectuer votre renouvellement en toute sécurité en 1 clic via le lien suivant :\n` +
      `${params.paymentUrl}\n\n` +
      `_Modes de paiement acceptés : MonCash (Haïti HTG), Carte Bancaire, Apple Pay, PayPal._\n\n` +
      `Merci pour votre confiance,\n` +
      `*L'équipe ${siteName}*`;

    emailBody =
      `Bonjour ${params.clientName},\n\n` +
      `Nous vous rappelons que votre service "${params.serviceName}" auprès de ${siteName} arrive à échéance le ${formattedDueDate}.\n\n` +
      `RÉSUMÉ DU RENOUVELLEMENT :\n` +
      `- Facture : ${params.invoiceNumber}\n` +
      `- Montant : ${amountFormatted}\n` +
      `- Date d'échéance : ${formattedDueDate}\n\n` +
      `Pour renouveler votre service en toute continuité, veuillez procéder au règlement sécurisé via le lien suivant :\n` +
      `${params.paymentUrl}\n\n` +
      `Modes de règlement acceptés : MonCash, Carte Bancaire, Apple Pay, Google Pay, PayPal.\n\n` +
      `Merci pour votre fidélité,\n` +
      `L'équipe ${siteName}\n` +
      `https://pay.bittonik.com`;

    emailHtml = renderBillingHtmlEmail({
      sourceSite: params.sourceSite,
      badgeLabel: "Échéance à venir",
      badgeColor: "#38bdf8",
      headline: "Avis de renouvellement de votre service",
      clientName: params.clientName,
      introParagraph: `Votre abonnement pour le service <strong>${params.serviceName}</strong> arrive prochainement à échéance le <strong>${formattedDueDate}</strong>. Afin d'assurer une continuité totale de service, vous pouvez régler votre facture dès maintenant en 1 clic.`,
      serviceName: params.serviceName,
      invoiceNumber: params.invoiceNumber,
      amountFormatted,
      dateLabel: "Date d'échéance",
      dateValue: formattedDueDate,
      ctaLabel: "Renouveler mon service maintenant →",
      ctaUrl: params.paymentUrl,
      footerNote:
        "Si vous avez déjà programmé ou effectué votre règlement, veuillez ignorer cet avis.",
    });
  }

  const cleanPhone = params.clientPhone ? cleanPhoneNumber(params.clientPhone) : "";
  const whatsappUrl = cleanPhone
    ? `https://wa.me/${cleanPhone}?text=${encodeURIComponent(whatsappText)}`
    : "";

  const mailtoUrl = params.clientEmail
    ? `mailto:${encodeURIComponent(params.clientEmail)}?subject=${encodeURIComponent(
        emailSubject
      )}&body=${encodeURIComponent(emailBody)}`
    : "";

  return {
    whatsappText,
    whatsappUrl,
    emailSubject,
    emailBody,
    emailHtml,
    mailtoUrl,
  };
}

/**
 * Generates an Option-A WhatsApp "Click-to-Chat" link.
 */
export function generateWhatsAppReminderUrl(params: {
  clientName: string;
  clientPhone: string;
  serviceName: string;
  sourceSite: string;
  amount: number | string;
  currency: string;
  dueDate: Date;
  startDate?: Date;
  invoiceNumber: string;
  paymentUrl: string;
  isGracePeriod?: boolean;
  messageType?: NotificationMessageType;
}): string {
  const result = buildClientNotificationMessage({
    clientName: params.clientName,
    clientPhone: params.clientPhone,
    serviceName: params.serviceName,
    sourceSite: params.sourceSite,
    amount: params.amount,
    currency: params.currency,
    dueDate: params.dueDate,
    startDate: params.startDate,
    invoiceNumber: params.invoiceNumber,
    paymentUrl: params.paymentUrl,
    messageType:
      params.messageType || (params.isGracePeriod ? "GRACE_PERIOD" : "RENEWAL_DUE"),
  });
  return result.whatsappUrl;
}

/**
 * Builds the direct Pay-Hub checkout link for an invoice.
 */
export function buildInvoiceCheckoutUrl(params: {
  invoiceId: string;
  invoiceNumber: string;
  clientEmail: string;
  clientName: string;
  amount: number;
  currency: string;
  sourceSite: string;
  serviceName: string;
  returnUrl?: string;
}): string {
  const appUrl = (
    process.env.NEXT_PUBLIC_APP_URL || "https://pay.bittonik.com"
  ).replace(/\/+$/, "");
  const url = new URL(`${appUrl}/checkout`);

  url.searchParams.set("invoice_id", params.invoiceId);
  url.searchParams.set("invoice_num", params.invoiceNumber);
  url.searchParams.set("user_id", `client_${params.clientEmail}`);
  url.searchParams.set("email", params.clientEmail);
  url.searchParams.set("full_name", params.clientName);
  url.searchParams.set("amount", params.amount.toString());
  url.searchParams.set("currency", params.currency.toUpperCase());
  url.searchParams.set("source_site", params.sourceSite.toUpperCase());
  url.searchParams.set("type", "SUBSCRIPTION");
  url.searchParams.set(
    "description",
    `${params.serviceName} (Facture ${params.invoiceNumber})`
  );
  url.searchParams.set(
    "return_url",
    params.returnUrl || `${appUrl}/success?invoice_id=${params.invoiceId}`
  );

  return url.toString();
}

/**
 * Checks whether an automated lifecycle email was already sent for a given invoice and due-date day.
 */
function hasAutoEmailBeenSentForDueDay(
  invoiceMetadata: any,
  type: NotificationMessageType,
  dueDayKey: string
): boolean {
  if (!invoiceMetadata || typeof invoiceMetadata !== "object") return false;
  const record = (invoiceMetadata as any).autoEmailsSent?.[type];
  if (!record) return false;
  return record.dueDay === dueDayKey;
}

/**
 * Dispatches a lifecycle email for an invoice and records anti-duplicate tracking in `invoice.metadata`.
 */
export async function sendInvoiceLifecycleEmail(params: {
  invoiceId: string;
  messageType: NotificationMessageType;
  dueDateForDisplay?: Date;
  provider?: string | null;
  gracePeriodDays?: number;
  startDate?: Date;
  markRenewalCovered?: boolean;
}) {
  const invoice = await prisma.invoice.findUnique({
    where: { id: params.invoiceId },
    include: { contract: true },
  });

  if (!invoice || !invoice.clientEmail) {
    return { sent: false, error: "Facture ou email client introuvable." };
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

  const displayDueDate = params.dueDateForDisplay || invoice.dueDate;
  const notif = buildClientNotificationMessage({
    clientName: invoice.clientName,
    clientEmail: invoice.clientEmail,
    clientPhone: invoice.clientPhone || undefined,
    serviceName: invoice.serviceName,
    sourceSite: invoice.sourceSite,
    amount: Number(invoice.amount),
    currency: invoice.currency,
    startDate: params.startDate || invoice.contract?.startDate || invoice.createdAt,
    dueDate: displayDueDate,
    gracePeriodDays: params.gracePeriodDays ?? invoice.contract?.gracePeriodDays ?? 3,
    invoiceNumber: invoice.invoiceNumber,
    paymentUrl,
    messageType: params.messageType,
    provider: params.provider ?? invoice.paymentProvider,
  });

  const emailResult = await sendPayHubEmail({
    to: invoice.clientEmail,
    subject: notif.emailSubject,
    text: notif.emailBody,
    html: notif.emailHtml,
    sourceSite: invoice.sourceSite,
  });

  if (emailResult.sent) {
    const dueDayKey = new Date(invoice.dueDate).toISOString().slice(0, 10);
    const existingMeta =
      invoice.metadata && typeof invoice.metadata === "object"
        ? (invoice.metadata as Record<string, any>)
        : {};
    const prevAuto =
      existingMeta.autoEmailsSent && typeof existingMeta.autoEmailsSent === "object"
        ? existingMeta.autoEmailsSent
        : {};

    const nowIso = new Date().toISOString();
    const updatedAuto: Record<string, any> = {
      ...prevAuto,
      [params.messageType]: {
        dueDay: dueDayKey,
        sentAt: nowIso,
        transport: emailResult.transportUsed,
      },
    };

    if (params.markRenewalCovered) {
      updatedAuto.RENEWAL_DUE = {
        dueDay: dueDayKey,
        sentAt: nowIso,
        coveredBy: "SERVICE_START",
      };
    }

    await prisma.invoice.update({
      where: { id: invoice.id },
      data: {
        reminderSentCount: { increment: 1 },
        lastReminderAt: new Date(),
        metadata: {
          ...existingMeta,
          autoEmailsSent: updatedAuto,
        },
      },
    });
  }

  return emailResult;
}

/**
 * Generates the next sequential invoice number (e.g. INV-2026-0001).
 */
export async function getNextInvoiceNumber(): Promise<string> {
  const currentYear = new Date().getFullYear();
  const count = await prisma.invoice.count();
  const seq = String(count + 1).padStart(4, "0");
  return `INV-${currentYear}-${seq}`;
}

/**
 * Generates the next sequential contract number (e.g. CTR-2026-0001).
 */
export async function getNextContractNumber(): Promise<string> {
  const currentYear = new Date().getFullYear();
  const count = await prisma.recurringContract.count();
  const seq = String(count + 1).padStart(4, "0");
  return `CTR-${currentYear}-${seq}`;
}

/**
 * Creates or retrieves a Customer in Pay-Hub and binds it to a recurring contract.
 */
export async function createRecurringContract(data: {
  serviceName: string;
  serviceDescription?: string;
  sourceSite: string;
  providerPayoutDestination?: string;
  clientName: string;
  clientEmail: string;
  clientPhone?: string;
  amount: number;
  currency?: string;
  billingCycle?: BillingCycle;
  customDays?: number;
  startDate?: Date;
  firstDueDate?: Date;
  gracePeriodDays?: number;
  reminderDaysBefore?: number;
  sendWelcomeEmail?: boolean;
  autoDebit?: boolean;
  preferredProvider?: PaymentProvider;
  webhookUrl?: string;
  metadata?: Record<string, any>;
}) {
  const emailCfg = await getEmailConfig();
  const contractNumber = await getNextContractNumber();
  const startDate = data.startDate || new Date();
  const billingCycle = data.billingCycle || "MONTHLY";
  const nextDueDate =
    data.firstDueDate || calculateNextDueDate(startDate, billingCycle, data.customDays);

  const reminderDaysBefore =
    data.reminderDaysBefore !== undefined && Number.isFinite(Number(data.reminderDaysBefore))
      ? Math.max(1, Math.min(60, Math.round(Number(data.reminderDaysBefore))))
      : emailCfg.defaultReminderDaysBefore || 5;

  // Link or create Customer
  const customer = await prisma.customer.upsert({
    where: {
      satelliteUserId_sourceSite: {
        satelliteUserId: `usr_${data.clientEmail.toLowerCase().trim()}`,
        sourceSite: data.sourceSite.toUpperCase().trim(),
      },
    },
    update: {
      name: data.clientName,
      phone: data.clientPhone || undefined,
    },
    create: {
      satelliteUserId: `usr_${data.clientEmail.toLowerCase().trim()}`,
      sourceSite: data.sourceSite.toUpperCase().trim(),
      email: data.clientEmail.toLowerCase().trim(),
      name: data.clientName,
      phone: data.clientPhone || null,
    },
  });

  const contract = await prisma.recurringContract.create({
    data: {
      contractNumber,
      serviceName: data.serviceName,
      serviceDescription: data.serviceDescription || null,
      sourceSite: data.sourceSite.toUpperCase().trim(),
      providerPayoutDestination: data.providerPayoutDestination || null,
      customerId: customer.id,
      clientName: data.clientName,
      clientEmail: data.clientEmail.toLowerCase().trim(),
      clientPhone: data.clientPhone || null,
      amount: data.amount,
      currency: (data.currency || "USD").toUpperCase(),
      billingCycle,
      customDays: data.customDays || null,
      startDate,
      nextDueDate,
      status: "ACTIVE",
      gracePeriodDays: data.gracePeriodDays ?? 3,
      autoDebit: data.autoDebit ?? false,
      preferredProvider: data.preferredProvider || null,
      webhookUrl: data.webhookUrl || null,
      metadata: {
        ...(data.metadata || {}),
        reminderDaysBefore,
      } as any,
    },
  });

  // Automatically generate the initial invoice with the first due date (or start date)
  try {
    const initialDueDate = data.firstDueDate || startDate;
    const initialInvoice = await createInvoiceForContract(contract.id, initialDueDate);

    // Send automatic SERVICE_START email if enabled
    const shouldSendWelcome =
      data.sendWelcomeEmail !== false && emailCfg.enabled && emailCfg.autoSendServiceStart;

    if (shouldSendWelcome) {
      const msUntilDue = initialDueDate.getTime() - Date.now();
      const withinLeadWindow = msUntilDue <= reminderDaysBefore * 24 * 60 * 60 * 1000;

      await sendInvoiceLifecycleEmail({
        invoiceId: initialInvoice.id,
        messageType: "SERVICE_START",
        startDate,
        dueDateForDisplay: initialDueDate,
        markRenewalCovered: withinLeadWindow,
      }).catch((mailErr) =>
        console.warn("[createRecurringContract] Welcome email warning:", mailErr)
      );
    }
  } catch (invErr) {
    console.warn("[createRecurringContract] Warning: Initial invoice auto-creation:", invErr);
  }

  return contract;
}

/**
 * Updates an existing recurring contract and synchronizes any linked UNPAID invoice.
 */
export async function updateRecurringContract(
  contractId: string,
  data: {
    serviceName?: string;
    serviceDescription?: string | null;
    amount?: number;
    currency?: string;
    billingCycle?: BillingCycle;
    customDays?: number | null;
    clientName?: string;
    clientEmail?: string;
    clientPhone?: string | null;
    nextDueDate?: Date;
    status?: RecurringContractStatus;
    gracePeriodDays?: number;
    reminderDaysBefore?: number;
  }
) {
  const existing = await prisma.recurringContract.findUnique({
    where: { id: contractId },
    select: { metadata: true },
  });

  const existingMeta =
    existing?.metadata && typeof existing.metadata === "object"
      ? (existing.metadata as Record<string, any>)
      : {};

  const updatedMeta =
    data.reminderDaysBefore !== undefined && Number.isFinite(Number(data.reminderDaysBefore))
      ? {
          ...existingMeta,
          reminderDaysBefore: Math.max(
            1,
            Math.min(60, Math.round(Number(data.reminderDaysBefore)))
          ),
        }
      : undefined;

  const updatedContract = await prisma.recurringContract.update({
    where: { id: contractId },
    data: {
      ...(data.serviceName && { serviceName: data.serviceName }),
      ...(data.serviceDescription !== undefined && {
        serviceDescription: data.serviceDescription,
      }),
      ...(data.amount !== undefined && { amount: data.amount }),
      ...(data.currency && { currency: data.currency.toUpperCase() }),
      ...(data.billingCycle && { billingCycle: data.billingCycle }),
      ...(data.customDays !== undefined && { customDays: data.customDays }),
      ...(data.clientName && { clientName: data.clientName }),
      ...(data.clientEmail && { clientEmail: data.clientEmail.toLowerCase().trim() }),
      ...(data.clientPhone !== undefined && { clientPhone: data.clientPhone }),
      ...(data.nextDueDate && { nextDueDate: data.nextDueDate }),
      ...(data.status && { status: data.status }),
      ...(data.gracePeriodDays !== undefined && {
        gracePeriodDays: data.gracePeriodDays,
      }),
      ...(updatedMeta && { metadata: updatedMeta as any }),
    },
  });

  // Automatically synchronize any existing UNPAID invoice linked to this contract!
  await prisma.invoice
    .updateMany({
      where: {
        contractId,
        status: "UNPAID",
      },
      data: {
        ...(data.serviceName && { serviceName: data.serviceName }),
        ...(data.amount !== undefined && { amount: data.amount }),
        ...(data.currency && { currency: data.currency.toUpperCase() }),
        ...(data.clientName && { clientName: data.clientName }),
        ...(data.clientEmail && {
          clientEmail: data.clientEmail.toLowerCase().trim(),
        }),
        ...(data.clientPhone !== undefined && { clientPhone: data.clientPhone }),
        ...(data.nextDueDate && { dueDate: data.nextDueDate }),
      },
    })
    .catch((err) =>
      console.warn("[updateRecurringContract] Sync invoice warning:", err)
    );

  return updatedContract;
}

/**
 * Deletes an existing recurring contract and its unpaid invoices.
 */
export async function deleteRecurringContract(contractId: string) {
  await prisma.invoice.deleteMany({
    where: {
      contractId,
      status: "UNPAID",
    },
  });

  await prisma.invoice
    .updateMany({
      where: { contractId },
      data: { contractId: null as any },
    })
    .catch(() => null);

  return await prisma.recurringContract.delete({
    where: { id: contractId },
  });
}

/**
 * Creates an invoice for a contract.
 */
export async function createInvoiceForContract(
  contractId: string,
  customDueDate?: Date
) {
  const contract = await prisma.recurringContract.findUnique({
    where: { id: contractId },
  });

  if (!contract) {
    throw new Error(`Contrat récurrent ${contractId} introuvable.`);
  }

  const invoiceNumber = await getNextInvoiceNumber();
  const dueDate = customDueDate || contract.nextDueDate;

  const invoice = await prisma.invoice.create({
    data: {
      invoiceNumber,
      contractId: contract.id,
      customerId: contract.customerId,
      sourceSite: contract.sourceSite,
      clientName: contract.clientName,
      clientEmail: contract.clientEmail,
      clientPhone: contract.clientPhone,
      serviceName: contract.serviceName,
      description:
        contract.serviceDescription ||
        `Renouvellement ${contract.serviceName} (${contract.billingCycle})`,
      amount: contract.amount,
      currency: contract.currency,
      dueDate,
      status: "UNPAID",
      metadata: {
        billingCycle: contract.billingCycle,
        contractNumber: contract.contractNumber,
      },
    },
  });

  return invoice;
}

/**
 * Marks an invoice as PAID, updates the parent contract's next due date,
 * sets status back to ACTIVE, dispatches satellite webhook, AND sends automatic email receipt!
 */
export async function settleInvoicePayment(params: {
  invoiceId: string;
  provider?: PaymentProvider | null;
  transactionId?: string;
  notes?: string;
  skipReceiptEmail?: boolean;
}) {
  const invoice = await prisma.invoice.findUnique({
    where: { id: params.invoiceId },
    include: { contract: true },
  });

  if (!invoice) {
    throw new Error(`Facture ${params.invoiceId} introuvable.`);
  }

  if (invoice.status === "PAID") {
    return { invoice, alreadyPaid: true };
  }

  const paidAt = new Date();

  // 1. Update invoice to PAID
  const updatedInvoice = await prisma.invoice.update({
    where: { id: invoice.id },
    data: {
      status: "PAID",
      paidAt,
      paymentProvider: params.provider || null,
      metadata: {
        ...(typeof invoice.metadata === "object" && invoice.metadata !== null
          ? (invoice.metadata as any)
          : {}),
        manualSettlement: !params.provider,
        paymentMethodNote: params.notes || "Règlement direct",
      },
    },
  });

  let computedNextDueDate: Date = invoice.dueDate;

  // 2. If bound to a contract, advance the next due date strictly from the contractual dueDate
  //    (NOT from paidAt when paid during grace period / late!), preserving the contractual day of month.
  if (invoice.contract) {
    const prevStatus = invoice.contract.status;

    computedNextDueDate = calculateNextDueDate(
      invoice.dueDate,
      invoice.contract.billingCycle,
      invoice.contract.customDays
    );

    // Only if a long-suspended contract (> 1 full billing cycle overdue) is being reactivated,
    // advance along the contractual anchor day until the next due date lies in the future.
    if (prevStatus === "SUSPENDED" && computedNextDueDate <= paidAt) {
      let guard = 0;
      while (computedNextDueDate <= paidAt && guard < 120) {
        computedNextDueDate = calculateNextDueDate(
          computedNextDueDate,
          invoice.contract.billingCycle,
          invoice.contract.customDays
        );
        guard++;
      }
    }

    await prisma.recurringContract.update({
      where: { id: invoice.contract.id },
      data: {
        status: "ACTIVE",
        lastBilledDate: paidAt,
        nextDueDate: computedNextDueDate,
      },
    });

    // 3. Dispatch satellite webhook
    const eventType =
      prevStatus === "SUSPENDED" ? "subscription.reactivated" : "subscription.renewed";

    await dispatchWebhookToSatellite({
      eventType,
      sourceSite: invoice.sourceSite,
      targetWebhookUrl: invoice.contract.webhookUrl || null,
      data: {
        contractId: invoice.contract.id,
        contractNumber: invoice.contract.contractNumber,
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        serviceName: invoice.serviceName,
        satelliteUserId: `usr_${invoice.clientEmail}`,
        clientEmail: invoice.clientEmail,
        clientName: invoice.clientName,
        amount: Number(invoice.amount),
        currency: invoice.currency,
        status: "ACTIVE",
        provider: params.provider || "MANUAL_CASH",
        paymentMethod: params.provider || "MANUAL_CASH",
        nextDueDate: computedNextDueDate.toISOString(),
        paidAt: paidAt.toISOString(),
      },
    });
  }

  // 4. Send automatic PAYMENT_CONFIRMATION receipt email to client
  let receiptEmailSent = false;
  if (!params.skipReceiptEmail) {
    try {
      const emailCfg = await getEmailConfig();
      if (emailCfg.enabled && emailCfg.autoSendPaymentReceipt) {
        const mailRes = await sendInvoiceLifecycleEmail({
          invoiceId: updatedInvoice.id,
          messageType: "PAYMENT_CONFIRMATION",
          dueDateForDisplay: computedNextDueDate,
          provider: params.provider || "MANUAL_CASH",
        });
        receiptEmailSent = mailRes.sent;
      }
    } catch (mailErr) {
      console.warn("[settleInvoicePayment] Receipt email warning:", mailErr);
    }
  }

  return {
    invoice: updatedInvoice,
    alreadyPaid: false,
    receiptEmailSent,
    nextDueDate: computedNextDueDate,
  };
}

/**
 * Returns the last recorded automatic scheduler execution state.
 */
export async function getRecurringSchedulerState() {
  try {
    const rec = await prisma.systemSetting.findUnique({
      where: { key: CRON_STATE_KEY },
    });
    return rec?.value || null;
  } catch {
    return null;
  }
}

/**
 * Automated Lifecycle & Email Reminder Processor:
 * 1. Scans all non-cancelled recurring contracts.
 * 2. Evaluates each contract's `reminderDaysBefore` (default 5 days before `nextDueDate`).
 * 3. Pre-generates the renewal invoice, transitions ACTIVE -> PENDING_RENEWAL, and sends `RENEWAL_DUE` email once.
 * 4. When `now >= nextDueDate`, transitions to `GRACE_PERIOD` and sends `GRACE_PERIOD` urgent email once.
 * 5. When `now >= nextDueDate + gracePeriodDays`, transitions to `SUSPENDED`, notifies satellite webhook, and sends `SERVICE_SUSPENDED` email once.
 */
export async function runRenewalsAndRemindersCheck() {
  if (isRenewalCheckRunning) {
    return { skipped: true, reason: "Already running" };
  }

  isRenewalCheckRunning = true;
  const now = new Date();
  const summary = {
    checkedContracts: 0,
    invoicesGenerated: 0,
    contractsMarkedPendingRenewal: 0,
    renewalEmailsSent: 0,
    servicesInGracePeriod: 0,
    graceEmailsSent: 0,
    servicesSuspended: 0,
    suspensionEmailsSent: 0,
    emailErrors: [] as string[],
  };

  try {
    const emailCfg = await getEmailConfig();

    const activeContracts = await prisma.recurringContract.findMany({
      where: {
        status: { in: ["ACTIVE", "PENDING_RENEWAL", "GRACE_PERIOD"] },
      },
      include: {
        invoices: {
          where: { status: "UNPAID" },
          orderBy: { createdAt: "desc" },
        },
      },
    });

    summary.checkedContracts = activeContracts.length;

    for (const contract of activeContracts) {
      const leadDays = getContractReminderDaysBefore(
        contract,
        emailCfg.defaultReminderDaysBefore || 5
      );
      const reminderWindowStart = new Date(
        contract.nextDueDate.getTime() - leadDays * 24 * 60 * 60 * 1000
      );
      const graceExpiry = new Date(
        contract.nextDueDate.getTime() +
          contract.gracePeriodDays * 24 * 60 * 60 * 1000
      );

      // Not yet within the contract's advance reminder window
      if (now < reminderWindowStart) {
        continue;
      }

      // Ensure an UNPAID invoice exists for this due cycle
      let activeInvoice = contract.invoices[0];
      if (!activeInvoice) {
        activeInvoice = await createInvoiceForContract(contract.id);
        summary.invoicesGenerated++;
      }

      const dueDayKey = new Date(activeInvoice.dueDate).toISOString().slice(0, 10);

      // PHASE 1: Advance Reminder Window (J - leadDays up to Due Date)
      if (now >= reminderWindowStart && now < contract.nextDueDate) {
        if (contract.status === "ACTIVE") {
          await prisma.recurringContract.update({
            where: { id: contract.id },
            data: { status: "PENDING_RENEWAL" },
          });
          summary.contractsMarkedPendingRenewal++;
        }

        if (
          emailCfg.enabled &&
          emailCfg.autoSendRenewalReminder &&
          !hasAutoEmailBeenSentForDueDay(activeInvoice.metadata, "RENEWAL_DUE", dueDayKey)
        ) {
          const mailRes = await sendInvoiceLifecycleEmail({
            invoiceId: activeInvoice.id,
            messageType: "RENEWAL_DUE",
          });
          if (mailRes.sent) {
            summary.renewalEmailsSent++;
          } else if (mailRes.error && !mailRes.notConfigured) {
            summary.emailErrors.push(`${contract.clientEmail}: ${mailRes.error}`);
          }
        }
      }
      // PHASE 2: Due Date Reached -> Grace Period
      else if (now >= contract.nextDueDate && now < graceExpiry) {
        if (contract.status !== "GRACE_PERIOD") {
          await prisma.recurringContract.update({
            where: { id: contract.id },
            data: { status: "GRACE_PERIOD" },
          });
          summary.servicesInGracePeriod++;
        }

        if (
          emailCfg.enabled &&
          emailCfg.autoSendGraceReminder &&
          !hasAutoEmailBeenSentForDueDay(activeInvoice.metadata, "GRACE_PERIOD", dueDayKey)
        ) {
          const mailRes = await sendInvoiceLifecycleEmail({
            invoiceId: activeInvoice.id,
            messageType: "GRACE_PERIOD",
            gracePeriodDays: contract.gracePeriodDays,
          });
          if (mailRes.sent) {
            summary.graceEmailsSent++;
          } else if (mailRes.error && !mailRes.notConfigured) {
            summary.emailErrors.push(`${contract.clientEmail}: ${mailRes.error}`);
          }
        }
      }
      // PHASE 3: Grace Period Expired -> Suspended
      else if (now >= graceExpiry) {
        if (contract.status !== "SUSPENDED") {
          await prisma.recurringContract.update({
            where: { id: contract.id },
            data: { status: "SUSPENDED" },
          });
          summary.servicesSuspended++;

          await dispatchWebhookToSatellite({
            eventType: "subscription.suspended",
            sourceSite: contract.sourceSite,
            targetWebhookUrl: contract.webhookUrl || null,
            data: {
              contractId: contract.id,
              contractNumber: contract.contractNumber,
              serviceName: contract.serviceName,
              clientEmail: contract.clientEmail,
              clientName: contract.clientName,
              status: "SUSPENDED",
              reason: "Grace period expired without payment",
              nextDueDate: contract.nextDueDate.toISOString(),
            },
          });
        }

        if (
          emailCfg.enabled &&
          emailCfg.autoSendSuspensionNotice &&
          !hasAutoEmailBeenSentForDueDay(
            activeInvoice.metadata,
            "SERVICE_SUSPENDED",
            dueDayKey
          )
        ) {
          const mailRes = await sendInvoiceLifecycleEmail({
            invoiceId: activeInvoice.id,
            messageType: "SERVICE_SUSPENDED",
          });
          if (mailRes.sent) {
            summary.suspensionEmailsSent++;
          } else if (mailRes.error && !mailRes.notConfigured) {
            summary.emailErrors.push(`${contract.clientEmail}: ${mailRes.error}`);
          }
        }
      }
    }

    // Record scheduler telemetry in PostgreSQL
    await prisma.systemSetting
      .upsert({
        where: { key: CRON_STATE_KEY },
        create: {
          key: CRON_STATE_KEY,
          value: {
            lastRunAt: now.toISOString(),
            summary,
          } as any,
        },
        update: {
          value: {
            lastRunAt: now.toISOString(),
            summary,
          } as any,
        },
      })
      .catch(() => {});

    return summary;
  } finally {
    isRenewalCheckRunning = false;
  }
}
