import nodemailer from "nodemailer";
import fs from "fs";
import path from "path";
import { prisma } from "./prisma";
import { resolveSatelliteConfig } from "./types";

export interface EmailSmtpConfig {
  enabled: boolean;
  fromName: string;
  fromEmail: string;
  replyToEmail: string;
  bccAdminEmail: string;
  defaultReminderDaysBefore: number;

  // Automation lifecycle toggles
  autoSendServiceStart: boolean;
  autoSendRenewalReminder: boolean;
  autoSendGraceReminder: boolean;
  autoSendSuspensionNotice: boolean;
  autoSendPaymentReceipt: boolean;

  // Primary SMTP (e.g. mail.bittonik.com)
  primaryEnabled: boolean;
  primaryHost: string;
  primaryPort: number;
  primarySecure: boolean;
  primaryUser: string;
  primaryPass: string;
  primaryAllowSelfSigned: boolean;

  // Fallback SMTP (Gmail + App Password)
  gmailEnabled: boolean;
  gmailUser: string;
  gmailAppPassword: string;

  updatedAt?: string;
}

const EMAIL_CONFIG_KEY = "email_smtp_config";
const EMAIL_CONFIG_FILE = path.join(process.cwd(), "data", "email_smtp_config.json");
const MASKED_SECRET = "••••••••••••••••";

let cachedEmailConfig: { config: EmailSmtpConfig; timestamp: number } | null = null;
const CACHE_TTL_MS = 10_000;

function getDefaultEmailConfig(): EmailSmtpConfig {
  const port = Number(process.env.SMTP_PORT) || 587;
  return {
    enabled: process.env.EMAIL_NOTIFICATIONS_ENABLED !== "false",
    fromName: process.env.SMTP_FROM_NAME || "BitTonik Pay-Hub / BWT",
    fromEmail:
      process.env.SMTP_FROM_EMAIL ||
      process.env.SMTP_USER ||
      process.env.GMAIL_USER ||
      "billing@bittonik.com",
    replyToEmail: process.env.SMTP_REPLY_TO || "",
    bccAdminEmail: process.env.SMTP_BCC_ADMIN || "",
    defaultReminderDaysBefore: Number(process.env.DEFAULT_REMINDER_DAYS_BEFORE) || 5,

    autoSendServiceStart: true,
    autoSendRenewalReminder: true,
    autoSendGraceReminder: true,
    autoSendSuspensionNotice: true,
    autoSendPaymentReceipt: true,

    primaryEnabled: true,
    primaryHost: process.env.SMTP_HOST || "mail.bittonik.com",
    primaryPort: port,
    primarySecure: process.env.SMTP_SECURE
      ? process.env.SMTP_SECURE === "true"
      : port === 465,
    primaryUser: process.env.SMTP_USER || "",
    primaryPass: process.env.SMTP_PASS || "",
    primaryAllowSelfSigned: process.env.SMTP_STRICT_TLS !== "true",

    gmailEnabled: true,
    gmailUser: process.env.GMAIL_USER || "",
    gmailAppPassword: process.env.GMAIL_APP_PASSWORD || "",
  };
}

/**
 * Loads the email SMTP & automation configuration (PostgreSQL -> file backup -> .env defaults).
 */
export async function getEmailConfig(): Promise<EmailSmtpConfig> {
  const now = Date.now();
  if (cachedEmailConfig && now - cachedEmailConfig.timestamp < CACHE_TTL_MS) {
    return cachedEmailConfig.config;
  }

  const defaults = getDefaultEmailConfig();

  try {
    const setting = await prisma.systemSetting.findUnique({
      where: { key: EMAIL_CONFIG_KEY },
    });
    if (setting?.value && typeof setting.value === "object") {
      const merged: EmailSmtpConfig = {
        ...defaults,
        ...(setting.value as any),
      };
      cachedEmailConfig = { config: merged, timestamp: now };
      return merged;
    }
  } catch (err: any) {
    console.warn("[Mailer] DB read for email_smtp_config warning:", err?.message);
  }

  try {
    if (fs.existsSync(EMAIL_CONFIG_FILE)) {
      const raw = JSON.parse(fs.readFileSync(EMAIL_CONFIG_FILE, "utf-8"));
      const merged: EmailSmtpConfig = { ...defaults, ...raw };
      cachedEmailConfig = { config: merged, timestamp: now };
      return merged;
    }
  } catch {
    // ignore
  }

  cachedEmailConfig = { config: defaults, timestamp: now };
  return defaults;
}

/**
 * Returns a sanitized view of EmailSmtpConfig with passwords masked for the Admin UI.
 */
export async function getSanitizedEmailConfig() {
  const cfg = await getEmailConfig();
  const hasPrimaryConfigured = Boolean(
    cfg.primaryEnabled && cfg.primaryHost && cfg.primaryUser && cfg.primaryPass
  );
  const hasGmailConfigured = Boolean(
    cfg.gmailEnabled && cfg.gmailUser && cfg.gmailAppPassword
  );

  return {
    ...cfg,
    primaryPass: cfg.primaryPass ? MASKED_SECRET : "",
    gmailAppPassword: cfg.gmailAppPassword ? MASKED_SECRET : "",
    hasPrimaryPass: Boolean(cfg.primaryPass),
    hasGmailAppPassword: Boolean(cfg.gmailAppPassword),
    hasPrimaryConfigured,
    hasGmailConfigured,
    isReadyToSend: cfg.enabled && (hasPrimaryConfigured || hasGmailConfigured),
  };
}

/**
 * Saves updated EmailSmtpConfig to PostgreSQL + file backup, preserving masked secrets if unchanged.
 */
export async function updateEmailConfig(
  updates: Partial<EmailSmtpConfig>
): Promise<EmailSmtpConfig> {
  const current = await getEmailConfig();

  const nextPrimaryPass =
    updates.primaryPass === undefined || updates.primaryPass === MASKED_SECRET
      ? current.primaryPass
      : updates.primaryPass.trim();

  const nextGmailPass =
    updates.gmailAppPassword === undefined || updates.gmailAppPassword === MASKED_SECRET
      ? current.gmailAppPassword
      : updates.gmailAppPassword.replace(/\s+/g, "");

  const nextPort =
    updates.primaryPort !== undefined
      ? Number(updates.primaryPort) || 587
      : current.primaryPort;

  const nextConfig: EmailSmtpConfig = {
    ...current,
    ...updates,
    primaryPort: nextPort,
    primarySecure:
      updates.primarySecure !== undefined
        ? Boolean(updates.primarySecure)
        : nextPort === 465,
    primaryPass: nextPrimaryPass,
    gmailAppPassword: nextGmailPass,
    defaultReminderDaysBefore: Math.max(
      1,
      Math.min(60, Number(updates.defaultReminderDaysBefore ?? current.defaultReminderDaysBefore) || 5)
    ),
    updatedAt: new Date().toISOString(),
  };

  try {
    await prisma.systemSetting.upsert({
      where: { key: EMAIL_CONFIG_KEY },
      create: { key: EMAIL_CONFIG_KEY, value: nextConfig as any },
      update: { value: nextConfig as any },
    });
  } catch (err: any) {
    console.warn("[Mailer] DB write warning, saving to file fallback:", err?.message);
  }

  try {
    const dir = path.dirname(EMAIL_CONFIG_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(EMAIL_CONFIG_FILE, JSON.stringify(nextConfig, null, 2), "utf-8");
  } catch {
    // ignore
  }

  cachedEmailConfig = { config: nextConfig, timestamp: Date.now() };
  return nextConfig;
}

export interface SendPayHubEmailParams {
  to: string;
  subject: string;
  text: string;
  html?: string;
  sourceSite?: string;
  skipBcc?: boolean;
  forceTransport?: "AUTO" | "PRIMARY" | "GMAIL";
}

export interface SendPayHubEmailResult {
  sent: boolean;
  transportUsed?: "PRIMARY_SMTP" | "GMAIL_FALLBACK";
  messageId?: string;
  primaryError?: string;
  error?: string;
  notConfigured?: boolean;
}

/**
 * Dispatches an email using primary SMTP (`mail.bittonik.com`) first,
 * with automatic instant failover to Gmail App Password (`smtp.gmail.com`) on any error.
 */
export async function sendPayHubEmail(
  params: SendPayHubEmailParams
): Promise<SendPayHubEmailResult> {
  const cfg = await getEmailConfig();

  if (!cfg.enabled && !params.forceTransport) {
    return {
      sent: false,
      error: "L'envoi d'emails est désactivé dans les paramètres Pay-Hub.",
    };
  }

  const recipient = (params.to || "").trim();
  if (!recipient || !recipient.includes("@")) {
    return { sent: false, error: "Adresse email destinataire invalide." };
  }

  const siteBrand = params.sourceSite
    ? resolveSatelliteConfig({ sourceSite: params.sourceSite }).displayName
    : "";
  const senderDisplayName = siteBrand
    ? `${siteBrand} via Pay-Hub`
    : cfg.fromName || "BitTonik Pay-Hub";

  const bcc =
    !params.skipBcc && cfg.bccAdminEmail && cfg.bccAdminEmail.includes("@") && cfg.bccAdminEmail.toLowerCase() !== recipient.toLowerCase()
      ? cfg.bccAdminEmail.trim()
      : undefined;

  const canTryPrimary =
    params.forceTransport !== "GMAIL" &&
    (cfg.primaryEnabled || params.forceTransport === "PRIMARY") &&
    Boolean(cfg.primaryHost && cfg.primaryUser && cfg.primaryPass);

  const canTryGmail =
    params.forceTransport !== "PRIMARY" &&
    (cfg.gmailEnabled || params.forceTransport === "GMAIL") &&
    Boolean(cfg.gmailUser && cfg.gmailAppPassword);

  if (!canTryPrimary && !canTryGmail) {
    return {
      sent: false,
      notConfigured: true,
      error:
        "Aucun serveur SMTP actif. Configurez mail.bittonik.com ou Gmail App Password dans l'onglet Emails de l'Admin /recurring.",
    };
  }

  let primaryError: string | undefined = undefined;

  // 1. Attempt Primary SMTP (mail.bittonik.com)
  if (canTryPrimary) {
    try {
      const primaryTransport = nodemailer.createTransport({
        host: cfg.primaryHost.trim(),
        port: cfg.primaryPort || 587,
        secure: cfg.primaryPort === 465 ? true : Boolean(cfg.primarySecure),
        auth: {
          user: cfg.primaryUser.trim(),
          pass: cfg.primaryPass,
        },
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
        tls: cfg.primaryAllowSelfSigned ? { rejectUnauthorized: false } : undefined,
      });

      const fromAddress = (cfg.fromEmail || cfg.primaryUser).trim();
      const info = await primaryTransport.sendMail({
        from: `"${senderDisplayName.replace(/"/g, "")}" <${fromAddress}>`,
        to: recipient,
        ...(cfg.replyToEmail ? { replyTo: cfg.replyToEmail.trim() } : {}),
        ...(bcc ? { bcc } : {}),
        subject: params.subject,
        text: params.text,
        ...(params.html ? { html: params.html } : {}),
      });

      return {
        sent: true,
        transportUsed: "PRIMARY_SMTP",
        messageId: info.messageId,
      };
    } catch (err: any) {
      primaryError = err?.message || "Échec connexion SMTP principal";
      console.warn(
        `[Mailer] Primary SMTP (${cfg.primaryHost}) failed: ${primaryError}. ${
          canTryGmail ? "Switching automatically to Gmail fallback..." : "No fallback configured."
        }`
      );
    }
  }

  // 2. Automatic Failover to Gmail SMTP (App Password)
  if (canTryGmail) {
    try {
      const cleanAppPassword = cfg.gmailAppPassword.replace(/\s+/g, "");
      const gmailTransport = nodemailer.createTransport({
        host: "smtp.gmail.com",
        port: 465,
        secure: true,
        auth: {
          user: cfg.gmailUser.trim(),
          pass: cleanAppPassword,
        },
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
      });

      const preferredReplyTo =
        cfg.replyToEmail?.trim() || cfg.fromEmail?.trim() || cfg.gmailUser.trim();

      const info = await gmailTransport.sendMail({
        from: `"${senderDisplayName.replace(/"/g, "")}" <${cfg.gmailUser.trim()}>`,
        to: recipient,
        replyTo: preferredReplyTo,
        ...(bcc ? { bcc } : {}),
        subject: params.subject,
        text: params.text,
        ...(params.html ? { html: params.html } : {}),
      });

      return {
        sent: true,
        transportUsed: "GMAIL_FALLBACK",
        messageId: info.messageId,
        primaryError,
      };
    } catch (gmailErr: any) {
      const gmailMsg = gmailErr?.message || "Échec Gmail SMTP";
      console.error("[Mailer] Gmail fallback also failed:", gmailMsg);
      return {
        sent: false,
        primaryError,
        error: primaryError
          ? `Principal (${cfg.primaryHost}) : ${primaryError} | Fallback Gmail : ${gmailMsg}`
          : `Gmail SMTP : ${gmailMsg}`,
      };
    }
  }

  return {
    sent: false,
    primaryError,
    error: primaryError || "Impossible d'expédier l'email.",
  };
}

/**
 * Renders a clean, corporate HTML billing email compatible with Gmail, Outlook, and Apple Mail.
 */
export function renderBillingHtmlEmail(params: {
  sourceSite: string;
  badgeLabel: string;
  badgeColor: string;
  headline: string;
  clientName: string;
  introParagraph: string;
  serviceName: string;
  invoiceNumber: string;
  amountFormatted: string;
  dateLabel: string;
  dateValue: string;
  ctaLabel?: string;
  ctaUrl?: string;
  footerNote?: string;
}): string {
  const brand = resolveSatelliteConfig({ sourceSite: params.sourceSite });
  const accent = brand.accentColor || "#2563eb";

  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
</head>
<body style="margin:0;padding:0;background-color:#0f172a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#e2e8f0;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#0f172a;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;background-color:#1e293b;border:1px solid #334155;border-radius:18px;overflow:hidden;">
          <tr>
            <td style="padding:24px 28px;background-color:#020617;border-bottom:1px solid #1e293b;">
              <table width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td>
                    <div style="font-size:18px;font-weight:800;color:#ffffff;">${brand.displayName}</div>
                    <div style="font-size:12px;color:#94a3b8;margin-top:2px;">Facturation & Services Récurrents • BitTonik Pay-Hub</div>
                  </td>
                  <td align="right">
                    <span style="display:inline-block;padding:5px 11px;border-radius:999px;font-size:11px;font-weight:700;background-color:${params.badgeColor}22;color:${params.badgeColor};border:1px solid ${params.badgeColor}55;">
                      ${params.badgeLabel}
                    </span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <h1 style="margin:0 0 16px 0;font-size:20px;font-weight:800;color:#ffffff;">${params.headline}</h1>
              <p style="margin:0 0 14px 0;font-size:14px;line-height:1.6;color:#cbd5e1;">Bonjour <strong>${params.clientName}</strong>,</p>
              <p style="margin:0 0 22px 0;font-size:14px;line-height:1.6;color:#cbd5e1;">${params.introParagraph}</p>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#0f172a;border:1px solid #334155;border-radius:14px;padding:18px;margin-bottom:24px;">
                <tr>
                  <td style="padding:6px 0;font-size:13px;color:#94a3b8;">Service</td>
                  <td align="right" style="padding:6px 0;font-size:13px;font-weight:700;color:#ffffff;">${params.serviceName}</td>
                </tr>
                <tr>
                  <td style="padding:6px 0;font-size:13px;color:#94a3b8;">Facture N°</td>
                  <td align="right" style="padding:6px 0;font-size:13px;font-family:monospace;color:#e2e8f0;">${params.invoiceNumber}</td>
                </tr>
                <tr>
                  <td style="padding:6px 0;font-size:13px;color:#94a3b8;">Montant</td>
                  <td align="right" style="padding:6px 0;font-size:16px;font-weight:800;color:${accent};">${params.amountFormatted}</td>
                </tr>
                <tr>
                  <td style="padding:6px 0;font-size:13px;color:#94a3b8;">${params.dateLabel}</td>
                  <td align="right" style="padding:6px 0;font-size:13px;font-weight:600;color:#f8fafc;">${params.dateValue}</td>
                </tr>
              </table>

              ${
                params.ctaUrl && params.ctaLabel
                  ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom:22px;">
                      <tr>
                        <td align="center">
                          <a href="${params.ctaUrl}" target="_blank" style="display:inline-block;padding:14px 28px;background-color:${accent};color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;border-radius:12px;">
                            ${params.ctaLabel}
                          </a>
                        </td>
                      </tr>
                    </table>
                    <p style="margin:0 0 18px 0;font-size:12px;color:#94a3b8;text-align:center;">
                      Modes acceptés : <strong>MonCash (HTG)</strong>, <strong>Carte Bancaire (Stripe)</strong>, <strong>PayPal</strong>
                    </p>`
                  : ""
              }

              ${
                params.footerNote
                  ? `<p style="margin:0 0 16px 0;font-size:13px;line-height:1.6;color:#94a3b8;">${params.footerNote}</p>`
                  : ""
              }

              <p style="margin:18px 0 0 0;font-size:13px;color:#cbd5e1;">
                Bien cordialement,<br />
                <strong>L'équipe ${brand.displayName}</strong>
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 28px;background-color:#020617;border-top:1px solid #1e293b;text-align:center;font-size:11px;color:#64748b;">
              Notification sécurisée envoyée automatiquement par <a href="https://pay.bittonik.com" style="color:#60a5fa;text-decoration:none;">BitTonik Pay-Hub</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
