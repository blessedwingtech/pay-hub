import { NextRequest, NextResponse } from "next/server";
import { promises as dns } from "dns";
import { verifyAdminAuth } from "@/lib/auth";
import {
  getEmailConfig,
  getSanitizedEmailConfig,
  renderBillingHtmlEmail,
  resolveAlignedPrimaryFromEmail,
  sendPayHubEmail,
  updateEmailConfig,
} from "@/lib/mailer";
import {
  getRecurringSchedulerState,
  runRenewalsAndRemindersCheck,
} from "@/lib/recurring";

export const dynamic = "force-dynamic";

async function runDomainDeliverabilityAudit(domain: string) {
  const cleanDomain = (domain || "bittonik.com").toLowerCase().trim();
  const checks: {
    domain: string;
    spf: string | null;
    dmarc: string | null;
    dkimFound: boolean;
    dkimSelector: string | null;
    mxHost: string | null;
    mxIp: string | null;
    ptrHost: string | null;
  } = {
    domain: cleanDomain,
    spf: null,
    dmarc: null,
    dkimFound: false,
    dkimSelector: null,
    mxHost: null,
    mxIp: null,
    ptrHost: null,
  };

  try {
    const txts = await dns.resolveTxt(cleanDomain);
    for (const entry of txts) {
      const joined = entry.join("");
      if (joined.toLowerCase().startsWith("v=spf1")) {
        checks.spf = joined;
      }
    }
  } catch {
    // ignore
  }

  try {
    const dmarcTxts = await dns.resolveTxt(`_dmarc.${cleanDomain}`);
    for (const entry of dmarcTxts) {
      const joined = entry.join("");
      if (joined.toLowerCase().startsWith("v=dmarc1")) {
        checks.dmarc = joined;
      }
    }
  } catch {
    // ignore
  }

  for (const sel of ["dkim", "default", "mail", "google", "s1", "selector1"]) {
    try {
      const dkimTxt = await dns.resolveTxt(`${sel}._domainkey.${cleanDomain}`);
      if (dkimTxt && dkimTxt.length > 0) {
        checks.dkimFound = true;
        checks.dkimSelector = `${sel}._domainkey.${cleanDomain}`;
        break;
      }
    } catch {
      // try next selector
    }
  }

  try {
    const mx = await dns.resolveMx(cleanDomain);
    if (mx && mx.length > 0) {
      const sorted = mx.sort((a, b) => a.priority - b.priority);
      checks.mxHost = sorted[0].exchange;
      const ips = await dns.resolve4(sorted[0].exchange);
      if (ips && ips.length > 0) {
        checks.mxIp = ips[0];
        const ptrs = await dns.reverse(ips[0]);
        if (ptrs && ptrs.length > 0) checks.ptrHost = ptrs[0];
      }
    }
  } catch {
    // ignore
  }

  return checks;
}

export async function GET(req: NextRequest) {
  try {
    if (!verifyAdminAuth(req)) {
      return NextResponse.json(
        { success: false, error: "Accès refusé. Clé d'administration requise." },
        { status: 401 }
      );
    }

    const [rawCfg, config, scheduler] = await Promise.all([
      getEmailConfig(),
      getSanitizedEmailConfig(),
      getRecurringSchedulerState(),
    ]);

    const alignedPrimaryFrom = resolveAlignedPrimaryFromEmail(rawCfg);

    return NextResponse.json({
      success: true,
      config: {
        ...config,
        alignedPrimaryFrom,
      },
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

    // Action 0: Live DNS Deliverability Audit (SPF / DKIM / DMARC / PTR)
    if (body.action === "diagnose") {
      const rawCfg = await getEmailConfig();
      const alignedFrom = resolveAlignedPrimaryFromEmail(rawCfg);
      const domain = alignedFrom.includes("@")
        ? alignedFrom.split("@")[1]
        : "bittonik.com";
      const audit = await runDomainDeliverabilityAudit(domain);
      return NextResponse.json({
        success: true,
        alignedFrom,
        audit,
      });
    }

    // Action 1: Run automated renewals & reminders check immediately on demand
    if (body.action === "run_check") {
      const summary = await runRenewalsAndRemindersCheck();
      const scheduler = await getRecurringSchedulerState();
      return NextResponse.json({
        success: true,
        summary,
        scheduler,
        message:
          "Vérification des échéances et envoi des rappels exécutés avec succès.",
      });
    }

    // Action 2: Send a real test email (Primary, Gmail Fallback, or Auto)
    if (body.action === "test") {
      const targetEmail = (body.testEmail || "").trim();
      if (!targetEmail || !targetEmail.includes("@")) {
        return NextResponse.json(
          {
            success: false,
            error: "Veuillez saisir une adresse email de test valide.",
          },
          { status: 400 }
        );
      }

      const forceTransport =
        body.forceTransport === "PRIMARY" || body.forceTransport === "GMAIL"
          ? body.forceTransport
          : "AUTO";

      const testHtml = renderBillingHtmlEmail({
        sourceSite: "BWT",
        badgeLabel: "Vérification Messagerie",
        badgeColor: "#1d4ed8",
        headline: "Confirmation de configuration de votre messagerie",
        clientName: "Équipe Blessed Wing Technology",
        introParagraph:
          "Ce message confirme le bon fonctionnement de vos notifications de facturation et de suivi des abonnements clients sur BitTonik Pay-Hub.",
        serviceName: "Hébergement & Services Récurrents BWT",
        invoiceNumber: "INV-2026-VERIF",
        amountFormatted: "15.00 USD",
        dateLabel: "Date d'émission",
        dateValue: new Date().toLocaleDateString("fr-FR", {
          day: "numeric",
          month: "long",
          year: "numeric",
        }),
        ctaLabel: "Accéder au portail Pay-Hub",
        ctaUrl: `${(process.env.NEXT_PUBLIC_APP_URL || "https://pay.bittonik.com").replace(/\/+$/, "")}/portal`,
      });

      const res = await sendPayHubEmail({
        to: targetEmail,
        subject: "Confirmation de messagerie - Blessed Wing Technology",
        text:
          "Bonjour,\n\nCe message confirme le bon fonctionnement des notifications transactionnelles de Blessed Wing Technology (BitTonik Pay-Hub).\n\nCordialement,\nBlessed Wing Technology",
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
          ? `Gmail SMTP (après bascule du principal : ${res.primaryError})`
          : "Gmail SMTP (Réputation Google directe)";

      return NextResponse.json({
        success: true,
        transportUsed: res.transportUsed,
        message: `Email de vérification livré à ${targetEmail} via ${usedLabel} !`,
      });
    }

    // Action 3: Save Email & Automation settings
    await updateEmailConfig(body.config || body);
    const rawCfg = await getEmailConfig();
    const sanitized = await getSanitizedEmailConfig();

    return NextResponse.json({
      success: true,
      config: {
        ...sanitized,
        alignedPrimaryFrom: resolveAlignedPrimaryFromEmail(rawCfg),
      },
      message:
        "Configuration SMTP & anti-spam enregistrée avec succès !",
    });
  } catch (err: any) {
    console.error("[API admin/email POST] Error:", err);
    return NextResponse.json(
      {
        success: false,
        error: err?.message || "Erreur lors de la sauvegarde.",
      },
      { status: 500 }
    );
  }
}
