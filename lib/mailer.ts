import nodemailer from "nodemailer";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { prisma } from "./prisma";
import { resolveSatelliteConfig } from "./types";

export type SmtpRoutingMode = "PRIMARY_FIRST" | "SMART_GMAIL" | "GMAIL_FIRST";

export interface EmailSmtpConfig {
  enabled: boolean;
  routingMode: SmtpRoutingMode;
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
    routingMode:
      (process.env.SMTP_ROUTING_MODE as SmtpRoutingMode) || "PRIMARY_FIRST",
    fromName: process.env.SMTP_FROM_NAME || "Blessed Wing Technology (BWT)",
    fromEmail:
      process.env.SMTP_FROM_EMAIL ||
      process.env.SMTP_USER ||
      "",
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
      if (!merged.routingMode) merged.routingMode = "PRIMARY_FIRST";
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
      if (!merged.routingMode) merged.routingMode = "PRIMARY_FIRST";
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

  const validRoutingModes: SmtpRoutingMode[] = [
    "PRIMARY_FIRST",
    "SMART_GMAIL",
    "GMAIL_FIRST",
  ];
  const nextRoutingMode: SmtpRoutingMode =
    updates.routingMode && validRoutingModes.includes(updates.routingMode)
      ? updates.routingMode
      : current.routingMode || "PRIMARY_FIRST";

  const nextConfig: EmailSmtpConfig = {
    ...current,
    ...updates,
    routingMode: nextRoutingMode,
    primaryPort: nextPort,
    primarySecure:
      updates.primarySecure !== undefined
        ? Boolean(updates.primarySecure)
        : nextPort === 465,
    primaryPass: nextPrimaryPass,
    gmailAppPassword: nextGmailPass,
    defaultReminderDaysBefore: Math.max(
      1,
      Math.min(
        60,
        Number(updates.defaultReminderDaysBefore ?? current.defaultReminderDaysBefore) || 5
      )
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

function extractEmailDomain(email: string, fallback = "bittonik.com"): string {
  const parts = email.trim().split("@");
  return parts.length === 2 && parts[1] ? parts[1].toLowerCase() : fallback;
}

/**
 * Resolves the strictly DMARC-aligned From address for Primary SMTP (`mail.bittonik.com`).
 * Prevents OpenDKIM / DMARC (`p=quarantine`, `t=s`) failures caused by an unverified placeholder `billing@bittonik.com`
 * differing from the authenticated SASL mailbox `primaryUser`.
 */
export function resolveAlignedPrimaryFromEmail(cfg: EmailSmtpConfig): string {
  const user = (cfg.primaryUser || "").trim();
  const explicitFrom = (cfg.fromEmail || "").trim();

  if (!explicitFrom) {
    return user.includes("@") ? user : "contact@bittonik.com";
  }

  // If fromEmail was left on the old default placeholder `billing@bittonik.com` while primaryUser
  // is a different real `@bittonik.com` mailbox, align strictly with primaryUser so OpenDKIM & Return-Path match 100%!
  if (
    user.includes("@") &&
    explicitFrom.toLowerCase() === "billing@bittonik.com" &&
    user.toLowerCase() !== "billing@bittonik.com"
  ) {
    return user;
  }

  // If primaryUser has a domain, ensure explicitFrom shares the same domain for strict DKIM `t=s` alignment
  if (user.includes("@")) {
    const userDomain = extractEmailDomain(user);
    const fromDomain = extractEmailDomain(explicitFrom);
    if (userDomain !== fromDomain) {
      return user;
    }
  }

  return explicitFrom;
}

async function attemptPrimarySmtpSend(
  cfg: EmailSmtpConfig,
  opts: {
    recipient: string;
    senderDisplayName: string;
    bcc?: string;
    subject: string;
    text: string;
    html?: string;
  }
): Promise<{ messageId: string }> {
  const fromAddress = resolveAlignedPrimaryFromEmail(cfg);
  const senderDomain = extractEmailDomain(fromAddress, "bittonik.com");
  const ehloHostname = (() => {
    try {
      const u = new URL(process.env.NEXT_PUBLIC_APP_URL || "https://pay.bittonik.com");
      return u.hostname && u.hostname.includes(".") ? u.hostname : `mail.${senderDomain}`;
    } catch {
      return `mail.${senderDomain}`;
    }
  })();

  const primaryTransport = nodemailer.createTransport({
    name: ehloHostname, // Prevents leaking Docker container ID in EHLO header!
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

  // Explicit RFC-5322 Message-ID aligned with the exact sender domain (prevents @docker-container-id spam penalty)
  const customMessageId = `<${crypto.randomUUID()}@${senderDomain}>`;
  const cleanReplyTo = cfg.replyToEmail?.trim() || fromAddress;

  const info = await primaryTransport.sendMail({
    from: `"${opts.senderDisplayName}" <${fromAddress}>`,
    to: opts.recipient,
    replyTo: cleanReplyTo,
    ...(opts.bcc ? { bcc: opts.bcc } : {}),
    envelope: {
      from: fromAddress,
      to: opts.bcc ? [opts.recipient, opts.bcc] : [opts.recipient],
    },
    messageId: customMessageId,
    subject: opts.subject,
    text: opts.text,
    ...(opts.html ? { html: opts.html } : {}),
    headers: {
      "X-Entity-Ref-ID": crypto.randomUUID(),
    },
  });

  return { messageId: info.messageId || customMessageId };
}

async function attemptGmailSmtpSend(
  cfg: EmailSmtpConfig,
  opts: {
    recipient: string;
    senderDisplayName: string;
    bcc?: string;
    subject: string;
    text: string;
    html?: string;
  }
): Promise<{ messageId: string }> {
  const cleanAppPassword = cfg.gmailAppPassword.replace(/\s+/g, "");
  const gmailAddr = cfg.gmailUser.trim();
  const gmailTransport = nodemailer.createTransport({
    name: "pay.bittonik.com",
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: {
      user: gmailAddr,
      pass: cleanAppPassword,
    },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });

  const customMessageId = `<${crypto.randomUUID()}@gmail.com>`;
  const realBittonikReply =
    cfg.replyToEmail?.trim() ||
    (cfg.primaryUser?.includes("@") ? cfg.primaryUser.trim() : "") ||
    gmailAddr;

  const info = await gmailTransport.sendMail({
    from: `"${opts.senderDisplayName}" <${gmailAddr}>`,
    to: opts.recipient,
    replyTo: realBittonikReply,
    ...(opts.bcc ? { bcc: opts.bcc } : {}),
    messageId: customMessageId,
    subject: opts.subject,
    text: opts.text,
    ...(opts.html ? { html: opts.html } : {}),
    headers: {
      "X-Entity-Ref-ID": crypto.randomUUID(),
    },
  });

  return { messageId: info.messageId || customMessageId };
}

/**
 * Dispatches an email using the configured routing strategy (`PRIMARY_FIRST`, `SMART_GMAIL`, or `GMAIL_FIRST`)
 * with automatic instant cross-failover so delivery never drops.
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
  // Clean sender display name without third-party "via ..." wording (prevents phishing/spoof heuristics)
  const senderDisplayName = (
    siteBrand ||
    cfg.fromName ||
    "Blessed Wing Technology"
  ).replace(/["<>]/g, "").trim();

  const bcc =
    !params.skipBcc &&
    cfg.bccAdminEmail &&
    cfg.bccAdminEmail.includes("@") &&
    cfg.bccAdminEmail.toLowerCase() !== recipient.toLowerCase()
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

  const recipientDomain = extractEmailDomain(recipient);
  const isGoogleRecipient =
    recipientDomain === "gmail.com" || recipientDomain === "googlemail.com";

  // Determine preferred order
  const preferGmailFirst =
    params.forceTransport === "GMAIL" ||
    (params.forceTransport !== "PRIMARY" &&
      canTryGmail &&
      (cfg.routingMode === "GMAIL_FIRST" ||
        (cfg.routingMode === "SMART_GMAIL" && isGoogleRecipient)));

  const sendOpts = {
    recipient,
    senderDisplayName,
    bcc,
    subject: params.subject,
    text: params.text,
    html: params.html,
  };

  if (preferGmailFirst) {
    let gmailErrText: string | undefined;
    if (canTryGmail) {
      try {
        const res = await attemptGmailSmtpSend(cfg, sendOpts);
        return {
          sent: true,
          transportUsed: "GMAIL_FALLBACK",
          messageId: res.messageId,
        };
      } catch (err: any) {
        gmailErrText = err?.message || "Échec Gmail SMTP";
        console.warn("[Mailer] Gmail preferred send failed, trying Primary SMTP:", gmailErrText);
      }
    }

    if (canTryPrimary) {
      try {
        const res = await attemptPrimarySmtpSend(cfg, sendOpts);
        return {
          sent: true,
          transportUsed: "PRIMARY_SMTP",
          messageId: res.messageId,
        };
      } catch (pErr: any) {
        const pMsg = pErr?.message || "Échec SMTP Principal";
        return {
          sent: false,
          error: gmailErrText
            ? `Gmail : ${gmailErrText} | Principal (${cfg.primaryHost}) : ${pMsg}`
            : pMsg,
        };
      }
    }

    return { sent: false, error: gmailErrText || "Impossible d'envoyer via Gmail." };
  }

  // Standard Primary First -> Gmail Failover
  let primaryError: string | undefined;
  if (canTryPrimary) {
    try {
      const res = await attemptPrimarySmtpSend(cfg, sendOpts);
      return {
        sent: true,
        transportUsed: "PRIMARY_SMTP",
        messageId: res.messageId,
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

  if (canTryGmail) {
    try {
      const res = await attemptGmailSmtpSend(cfg, sendOpts);
      return {
        sent: true,
        transportUsed: "GMAIL_FALLBACK",
        messageId: res.messageId,
        primaryError,
      };
    } catch (gmailErr: any) {
      const gmailMsg = gmailErr?.message || "Échec Gmail SMTP";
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
 * Renders a high-deliverability, clean white corporate transactional HTML email
 * modeled after Stripe/Google Workspace receipts to maximize Gmail Primary Inbox placement.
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
  const accent = "#1d4ed8";

  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${params.headline}</title>
</head>
<body style="margin:0;padding:0;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e293b;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f8fafc;padding:28px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="padding:22px 28px;border-bottom:1px solid #f1f5f9;">
              <table width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td>
                    <div style="font-size:17px;font-weight:700;color:#0f172a;">${brand.displayName}</div>
                    <div style="font-size:12px;color:#64748b;margin-top:2px;">Service Facturation &amp; Abonnements</div>
                  </td>
                  <td align="right">
                    <span style="display:inline-block;padding:4px 10px;border-radius:6px;font-size:11px;font-weight:600;background-color:#f1f5f9;color:#334155;border:1px solid #cbd5e1;">
                      ${params.badgeLabel}
                    </span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <h2 style="margin:0 0 16px 0;font-size:18px;font-weight:700;color:#0f172a;">${params.headline}</h2>
              <p style="margin:0 0 14px 0;font-size:14px;line-height:1.6;color:#334155;">Bonjour ${params.clientName},</p>
              <p style="margin:0 0 22px 0;font-size:14px;line-height:1.6;color:#334155;">${params.introParagraph}</p>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:16px;margin-bottom:24px;">
                <tr>
                  <td style="padding:6px 0;font-size:13px;color:#64748b;">Service concerné</td>
                  <td align="right" style="padding:6px 0;font-size:13px;font-weight:600;color:#0f172a;">${params.serviceName}</td>
                </tr>
                <tr>
                  <td style="padding:6px 0;font-size:13px;color:#64748b;">Référence facture</td>
                  <td align="right" style="padding:6px 0;font-size:13px;font-weight:600;color:#0f172a;">${params.invoiceNumber}</td>
                </tr>
                <tr>
                  <td style="padding:6px 0;font-size:13px;color:#64748b;">Montant</td>
                  <td align="right" style="padding:6px 0;font-size:15px;font-weight:700;color:#0f172a;">${params.amountFormatted}</td>
                </tr>
                <tr>
                  <td style="padding:6px 0;font-size:13px;color:#64748b;">${params.dateLabel}</td>
                  <td align="right" style="padding:6px 0;font-size:13px;font-weight:600;color:#0f172a;">${params.dateValue}</td>
                </tr>
              </table>

              ${
                params.ctaUrl && params.ctaLabel
                  ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom:20px;">
                      <tr>
                        <td align="left">
                          <a href="${params.ctaUrl}" target="_blank" style="display:inline-block;padding:12px 24px;background-color:${accent};color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;border-radius:8px;">
                            ${params.ctaLabel}
                          </a>
                        </td>
                      </tr>
                    </table>
                    <p style="margin:0 0 16px 0;font-size:12px;color:#64748b;">
                      Lien direct : <a href="${params.ctaUrl}" style="color:${accent};text-decoration:underline;">${params.ctaUrl}</a>
                    </p>`
                  : ""
              }

              ${
                params.footerNote
                  ? `<p style="margin:0 0 16px 0;font-size:13px;line-height:1.6;color:#475569;">${params.footerNote}</p>`
                  : ""
              }

              <p style="margin:20px 0 0 0;font-size:14px;line-height:1.5;color:#334155;">
                Cordialement,<br />
                <strong>${brand.displayName}</strong>
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 28px;background-color:#f8fafc;border-top:1px solid #e2e8f0;font-size:11px;line-height:1.5;color:#64748b;">
              Cet email transactionnel concerne votre contrat de service actif auprès de ${brand.displayName} (BitTonik Pay-Hub • pay.bittonik.com). Pour toute question, répondez directement à ce message.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
