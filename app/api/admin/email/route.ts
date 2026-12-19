import { NextRequest, NextResponse } from "next/server";
import { verifyAdminAuth } from "@/lib/auth";
import {
  getSanitizedEmailConfig,
  renderBillingHtmlEmail,
  sendPayHubEmail,
  updateEmailConfig,
} from "@/lib/mailer";
import {
  getRecurringSchedulerState,
  runRenewalsAndRemindersCheck,
} from "@/lib/recurring";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    if (!verifyAdminAuth(req)) {
      return NextResponse.json(
        { success: false, error: "Accès refusé. Clé d'administration requise." },
        { status: 401 }
      );
    }

    const [config, scheduler] = await Promise.all([
      getSanitizedEmailConfig(),
      getRecurringSchedulerState(),
    ]);

    return NextResponse.json({
      success: true,
      config,
      scheduler,
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || "Erreur serveur." },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!verifyAdminAuth(req)) {
      return NextResponse.json(
        { success: false, error: "Accès refusé. Clé d'administration requise." },
        { status: 401 }
      );
    }

    const body = await req.json();

    // Action 1: Run automated renewals & reminders check immediately on demand
    if (body.action === "run_check") {
      const summary = await runRenewalsAndRemindersCheck();
      const scheduler = await getRecurringSchedulerState();
      return NextResponse.json({
        success: true,
        summary,
        scheduler,
        message: "Vérification des échéances et envoi des rappels exécutés avec succès.",
      });
    }

    // Action 2: Send a real test email (Primary, Gmail Fallback, or Auto)
    if (body.action === "test") {
      const targetEmail = (body.testEmail || "").trim();
      if (!targetEmail || !targetEmail.includes("@")) {
        return NextResponse.json(
          { success: false, error: "Veuillez saisir une adresse email de test valide." },
          { status: 400 }
        );
      }

      const forceTransport =
        body.forceTransport === "PRIMARY" || body.forceTransport === "GMAIL"
          ? body.forceTransport
          : "AUTO";

      const testHtml = renderBillingHtmlEmail({
        sourceSite: "BWT",
        badgeLabel: "Test SMTP Réussi",
        badgeColor: "#10b981",
        headline: "Connexion Email Pay-Hub Opérationnelle",
        clientName: "Administrateur BitTonik",
        introParagraph:
          "Cet email confirme que le moteur d'envoi automatique de <strong>BitTonik Pay-Hub</strong> (rappels d'échéance J-5, période de grâce, reçus de paiement) fonctionne parfaitement.",
        serviceName: "Test Infrastructure Mail & Fallback",
        invoiceNumber: "TEST-SMTP-OK",
        amountFormatted: "10.00 USD",
        dateLabel: "Date du test",
        dateValue: new Date().toLocaleString("fr-FR"),
        ctaLabel: "Ouvrir Pay-Hub →",
        ctaUrl: process.env.NEXT_PUBLIC_APP_URL || "https://pay.bittonik.com",
      });

      const res = await sendPayHubEmail({
        to: targetEmail,
        subject: "[Pay-Hub] Test de connexion SMTP & Rappels Automatiques",
        text:
          "Test réussi ! Le moteur d'envoi automatique d'emails de BitTonik Pay-Hub est opérationnel.",
        html: testHtml,
        sourceSite: "BWT",
        skipBcc: true,
        forceTransport,
      });

      if (!res.sent) {
        return NextResponse.json(
          {
            success: false,
            error: res.error || "Échec de l'envoi du mail de test.",
            primaryError: res.primaryError,
          },
          { status: 502 }
        );
      }

      const usedLabel =
        res.transportUsed === "PRIMARY_SMTP"
          ? "Serveur Principal (mail.bittonik.com)"
          : res.primaryError
          ? `Gmail Fallback (après échec du principal : ${res.primaryError})`
          : "Gmail SMTP (App Password)";

      return NextResponse.json({
        success: true,
        transportUsed: res.transportUsed,
        message: `Email de test livré à ${targetEmail} via ${usedLabel} !`,
      });
    }

    // Action 3: Save Email & Automation settings
    await updateEmailConfig(body.config || body);
    const sanitized = await getSanitizedEmailConfig();

    return NextResponse.json({
      success: true,
      config: sanitized,
      message: "Configuration SMTP & rappels automatiques enregistrée avec succès !",
    });
  } catch (err: any) {
    console.error("[API admin/email POST] Error:", err);
    return NextResponse.json(
      { success: false, error: err?.message || "Erreur lors de la sauvegarde." },
      { status: 500 }
    );
  }
}
