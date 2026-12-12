"use client";

import React, { Suspense, useState, useEffect, useMemo } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  CreditCard,
  ShieldCheck,
  Check,
  AlertCircle,
  ArrowRight,
  Lock,
  Smartphone,
  CheckCircle2,
  XCircle,
} from "lucide-react";
import { PaymentProvider, resolveSatelliteConfig } from "@/lib/types";

interface LoadedCheckoutSession {
  id: string;
  sourceSite: string;
  amount: number;
  currency: string;
  type: "ONE_TIME" | "SUBSCRIPTION" | "DONATION";
  planId?: string | null;
  description?: string;
  email?: string;
  fullName?: string;
  cancelUrl: string;
  returnUrl: string;
  allowedProviders: PaymentProvider[];
  status: "OPEN" | "PROCESSING" | "COMPLETED" | "EXPIRED";
  expiresAt: string;
  branding: {
    displayName: string;
    accentColor: string;
    logoText: string;
    logoUrl?: string | null;
  };
}

interface MethodStatusInfo {
  provider: PaymentProvider;
  available: boolean;
  status: "ACTIVE" | "MAINTENANCE";
  maintenanceMessage?: string | null;
}

function CheckoutContent() {
  const searchParams = useSearchParams();

  // Check for server-side tamper-proof session ID first
  const sessionIdParam = searchParams.get("session_id") || searchParams.get("sessionId") || "";

  // Parse legacy / HMAC-signed parameters from SSO / Satellite call
  const userId = searchParams.get("user_id") || searchParams.get("userId") || "guest_user";
  const emailParam = searchParams.get("email") || "";
  const fullNameParam = searchParams.get("full_name") || searchParams.get("fullName") || "";
  const rawAmountParam = searchParams.get("amount");
  const amountParam = rawAmountParam || "29.99";
  const currencyParam = (searchParams.get("currency") || "USD").toUpperCase();
  const sourceSiteParam = (
    searchParams.get("source_site") ||
    searchParams.get("sourceSite") ||
    "BITTONIK"
  ).toUpperCase();
  const typeParam = (searchParams.get("type") || "ONE_TIME") as
    | "ONE_TIME"
    | "SUBSCRIPTION"
    | "DONATION";
  const planIdParam = searchParams.get("plan_id") || searchParams.get("planId") || "";
  const descriptionParam = searchParams.get("description") || "";
  const returnUrlParam =
    searchParams.get("return_url") || searchParams.get("returnUrl") || "https://bittonik.com";
  const cancelUrlParam =
    searchParams.get("cancel_url") || searchParams.get("cancelUrl") || returnUrlParam;
  const invoiceIdParam = searchParams.get("invoice_id") || searchParams.get("invoiceId") || "";

  // Metadata & optional HMAC anti-tamper signature on query-param URLs
  const rawMetadataParam = searchParams.get("metadata");
  const signatureParam = searchParams.get("sig") || searchParams.get("signature") || "";
  const timestampParam = searchParams.get("ts") || searchParams.get("timestamp") || "";

  const parsedQueryMetadata = useMemo(() => {
    if (!rawMetadataParam) return {};
    try {
      const parsed = JSON.parse(rawMetadataParam);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }, [rawMetadataParam]);

  // Dynamic branding & webhook parameters
  const siteNameParam = searchParams.get("site_name") || searchParams.get("siteName") || "";
  const accentColorParam =
    searchParams.get("accent_color") || searchParams.get("accentColor") || "";
  const logoTextParam = searchParams.get("logo_text") || searchParams.get("logoText") || "";
  const logoUrlParam = searchParams.get("logo_url") || searchParams.get("logoUrl") || "";
  const webhookUrlParam = searchParams.get("webhook_url") || searchParams.get("webhookUrl") || "";

  // Session & Gateway status states
  const [serverSession, setServerSession] = useState<LoadedCheckoutSession | null>(null);
  const [sessionLoading, setSessionLoading] = useState<boolean>(Boolean(sessionIdParam));
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [signatureInvalidReason, setSignatureInvalidReason] = useState<string | null>(null);

  const [methodsStatus, setMethodsStatus] = useState<Record<
    PaymentProvider,
    MethodStatusInfo
  > | null>(null);

  // Form states
  const [email, setEmail] = useState(emailParam);
  const [fullName, setFullName] = useState(fullNameParam);
  const [selectedProvider, setSelectedProvider] = useState<PaymentProvider>(
    currencyParam === "HTG" ? "MONCASH" : "STRIPE"
  );
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [exchangeRate, setExchangeRate] = useState<number>(135.0);

  // 1. Load live gateway availability & exchange rate
  useEffect(() => {
    fetch("/api/v1/methods/status")
      .then((res) => res.json())
      .then((data) => {
        if (data?.exchangeRate?.usdToHtg && typeof data.exchangeRate.usdToHtg === "number") {
          setExchangeRate(data.exchangeRate.usdToHtg);
        }
        if (data?.methods) {
          setMethodsStatus(data.methods);
        }
      })
      .catch(() => {
        // Fallback to rates endpoint if needed
        fetch("/api/currency/rates")
          .then((r) => r.json())
          .then((d) => {
            if (d?.rate && typeof d.rate === "number") setExchangeRate(d.rate);
          })
          .catch(() => {});
      });
  }, []);

  // 2. Load server-side Checkout Session if `session_id` is in URL
  useEffect(() => {
    if (!sessionIdParam) return;
    setSessionLoading(true);
    setSessionError(null);

    fetch(`/api/v1/checkout/sessions/${encodeURIComponent(sessionIdParam)}`)
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok || !data.success || !data.session) {
          throw new Error(data.error || "Session de paiement introuvable ou expirée.");
        }
        const sess: LoadedCheckoutSession = data.session;
        setServerSession(sess);
        if (sess.email) setEmail(sess.email);
        if (sess.fullName) setFullName(sess.fullName);
        if (sess.currency === "HTG" && sess.allowedProviders.includes("MONCASH")) {
          setSelectedProvider("MONCASH");
        }
      })
      .catch((err: any) => {
        setSessionError(err?.message || "Impossible de charger la session de paiement.");
      })
      .finally(() => {
        setSessionLoading(false);
      });
  }, [sessionIdParam]);

  // 3. Validate optional HMAC signature immediately when `/checkout?...&sig=...` loads
  useEffect(() => {
    if (sessionIdParam || !signatureParam) return;

    fetch("/api/v1/checkout/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        amount: parseFloat(amountParam) || 0,
        rawAmount: rawAmountParam,
        currency: currencyParam,
        metadata: parsedQueryMetadata,
        rawMetadata: rawMetadataParam,
        sourceSite: sourceSiteParam,
        signature: signatureParam,
        timestamp: timestampParam || undefined,
      }),
    })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok || !data.valid) {
          setSignatureInvalidReason(
            data.error ||
              "Signature de sécurité invalide : les paramètres de paiement ont été modifiés."
          );
        }
      })
      .catch(() => {});
  }, [
    sessionIdParam,
    signatureParam,
    amountParam,
    rawAmountParam,
    currencyParam,
    parsedQueryMetadata,
    rawMetadataParam,
    sourceSiteParam,
    timestampParam,
  ]);

  // Resolve effective checkout parameters (Server Session takes strict precedence)
  const effectiveCurrency = serverSession ? serverSession.currency : currencyParam;
  const effectiveAmount = serverSession ? Number(serverSession.amount) : parseFloat(amountParam) || 0;
  const effectiveType = serverSession ? serverSession.type : typeParam;
  const effectiveDescription = serverSession ? serverSession.description : descriptionParam;
  const allowedProviders: PaymentProvider[] = serverSession?.allowedProviders || [
    "STRIPE",
    "PAYPAL",
    "MONCASH",
  ];

  const siteConfig = useMemo(() => {
    if (serverSession) {
      return resolveSatelliteConfig({
        sourceSite: serverSession.sourceSite,
        siteName: serverSession.branding.displayName,
        accentColor: serverSession.branding.accentColor,
        logoText: serverSession.branding.logoText,
        logoUrl: serverSession.branding.logoUrl || undefined,
      });
    }
    return resolveSatelliteConfig({
      sourceSite: sourceSiteParam,
      siteName: siteNameParam,
      accentColor: accentColorParam,
      logoText: logoTextParam,
      logoUrl: logoUrlParam,
      webhookUrl: webhookUrlParam,
    });
  }, [
    serverSession,
    sourceSiteParam,
    siteNameParam,
    accentColorParam,
    logoTextParam,
    logoUrlParam,
    webhookUrlParam,
  ]);

  // Auto-select an active & allowed payment method if current selection is in maintenance
  useEffect(() => {
    const isMethodUsable = (p: PaymentProvider) =>
      allowedProviders.includes(p) && (!methodsStatus || methodsStatus[p]?.available !== false);

    if (!isMethodUsable(selectedProvider)) {
      const preferredOrder: PaymentProvider[] =
        effectiveCurrency === "HTG"
          ? ["MONCASH", "STRIPE", "PAYPAL"]
          : ["STRIPE", "PAYPAL", "MONCASH"];
      const firstAvailable = preferredOrder.find(isMethodUsable);
      if (firstAvailable) {
        setSelectedProvider(firstAvailable);
      }
    }
  }, [methodsStatus, allowedProviders, selectedProvider, effectiveCurrency]);

  const htgAmount =
    effectiveCurrency === "HTG"
      ? Math.round(effectiveAmount)
      : Math.round(effectiveAmount * exchangeRate);

  const usdEquivalent =
    effectiveCurrency === "HTG" && exchangeRate > 0
      ? (effectiveAmount / exchangeRate).toFixed(2)
      : null;

  const isProviderDisabled = (p: PaymentProvider) => {
    if (!allowedProviders.includes(p)) return true;
    if (methodsStatus && methodsStatus[p]?.available === false) return true;
    return false;
  };

  const handleCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (signatureInvalidReason) return;

    setLoading(true);
    setErrorMessage(null);

    if (!email) {
      setErrorMessage("Veuillez saisir votre adresse email pour la facturation.");
      setLoading(false);
      return;
    }

    if (isProviderDisabled(selectedProvider)) {
      setErrorMessage(
        methodsStatus?.[selectedProvider]?.maintenanceMessage ||
          "Ce mode de paiement est temporairement indisponible. Veuillez en choisir un autre."
      );
      setLoading(false);
      return;
    }

    try {
      const payload = serverSession
        ? {
            sessionId: serverSession.id,
            provider: selectedProvider,
            email,
            fullName,
          }
        : {
            userId,
            email,
            fullName,
            amount: effectiveAmount,
            rawAmount: rawAmountParam,
            currency: effectiveCurrency,
            sourceSite: siteConfig.name,
            provider: selectedProvider,
            type: effectiveType,
            planId: planIdParam,
            invoiceId: invoiceIdParam || undefined,
            description:
              effectiveDescription ||
              `${siteConfig.displayName} - ${
                effectiveType === "SUBSCRIPTION" ? "Abonnement" : "Achat"
              }`,
            returnUrl: returnUrlParam,
            cancelUrl: cancelUrlParam,
            webhookUrl: siteConfig.webhookUrl || undefined,
            siteName: siteConfig.displayName,
            accentColor: siteConfig.accentColor,
            logoText: siteConfig.logoText,
            logoUrl: siteConfig.logoUrl,
            metadata: parsedQueryMetadata,
            rawMetadata: rawMetadataParam,
            signature: signatureParam || undefined,
            timestamp: timestampParam || undefined,
          };

      const res = await fetch("/api/checkout/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await res.json();

      if (!res.ok || !data.checkoutUrl) {
        throw new Error(data.error || "Impossible d'initialiser le paiement.");
      }

      window.location.href = data.checkoutUrl;
    } catch (err: any) {
      console.error("Checkout submission failed:", err);
      setErrorMessage(
        err.message || "Une erreur est survenue lors du démarrage du paiement."
      );
      setLoading(false);
    }
  };

  // Loading view for server session
  if (sessionLoading) {
    return (
      <div className="flex-1 flex items-center justify-center p-12 min-h-[60vh]">
        <div className="text-center space-y-4">
          <div className="w-10 h-10 border-4 border-blue-500 border-t-transparent rounded-full animate-spin mx-auto"></div>
          <p className="text-sm text-slate-400">
            Vérification sécurisée de votre session de paiement...
          </p>
        </div>
      </div>
    );
  }

  // Error or Closed/Completed state for server session
  if (sessionIdParam && (sessionError || serverSession?.status === "COMPLETED" || serverSession?.status === "EXPIRED")) {
    const isCompleted = serverSession?.status === "COMPLETED";
    return (
      <div className="py-16 px-4 max-w-lg mx-auto w-full">
        <div className="glass-panel p-8 rounded-3xl border border-slate-800 text-center space-y-5">
          {isCompleted ? (
            <div className="w-16 h-16 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-8 h-8" />
            </div>
          ) : (
            <div className="w-16 h-16 rounded-full bg-rose-500/10 border border-rose-500/30 text-rose-400 flex items-center justify-center mx-auto">
              <XCircle className="w-8 h-8" />
            </div>
          )}
          <h1 className="text-xl font-bold text-white">
            {isCompleted
              ? "Session déjà réglée"
              : serverSession?.status === "EXPIRED"
              ? "Session de paiement expirée"
              : "Session invalide"}
          </h1>
          <p className="text-sm text-slate-400">
            {isCompleted
              ? "Ce paiement a déjà été validé avec succès."
              : sessionError ||
                "Le délai de validité de cette session est dépassé. Veuillez relancer l'opération depuis votre application."}
          </p>
          {serverSession && (
            <a
              href={isCompleted ? serverSession.returnUrl : serverSession.cancelUrl}
              className="inline-flex items-center justify-center gap-2 w-full py-3 rounded-xl font-semibold text-white bg-blue-600 hover:bg-blue-700 transition"
            >
              <span>Retourner sur {siteConfig.displayName}</span>
              <ArrowRight className="w-4 h-4" />
            </a>
          )}
        </div>
      </div>
    );
  }

  const anyMethodAvailable =
    !methodsStatus ||
    allowedProviders.some((p) => methodsStatus[p]?.available !== false);

  return (
    <div className="py-10 px-4 sm:px-6 lg:px-8 max-w-5xl mx-auto w-full">
      {/* Top Banner Info with Dynamic Branding */}
      <div className="mb-8 flex items-center justify-between border-b border-slate-800 pb-4">
        <div className="flex items-center gap-3.5">
          {siteConfig.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={siteConfig.logoUrl}
              alt={siteConfig.displayName}
              className="w-11 h-11 rounded-xl object-cover border border-slate-800 shadow-md"
            />
          ) : (
            <div
              className="w-11 h-11 rounded-xl flex items-center justify-center font-bold text-white text-sm shadow-md transition-transform"
              style={{
                backgroundColor: `${siteConfig.accentColor}25`,
                borderColor: `${siteConfig.accentColor}60`,
                borderWidth: "1px",
                color: siteConfig.accentColor,
              }}
            >
              {siteConfig.logoText}
            </div>
          )}
          <div>
            <div className="text-xs text-slate-400">Paiement sécurisé pour</div>
            <div className="text-lg font-bold text-white flex items-center gap-2">
              <span>{siteConfig.displayName}</span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-400">
                {siteConfig.name}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 text-xs text-slate-400 bg-slate-900/80 px-3 py-1 rounded-full border border-slate-800">
          <Lock className="w-3.5 h-3.5 text-emerald-400" />
          <span className="hidden sm:inline">
            {serverSession || signatureParam
              ? "Session Signée & Verrouillée"
              : "Pay-Hub Encrypted Gateway"}
          </span>
          <span className="sm:hidden">Sécurisé</span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Left Column: Order Summary */}
        <div className="lg:col-span-5 space-y-6">
          <div className="glass-panel p-6 rounded-2xl border border-slate-800 space-y-6">
            <h2 className="font-semibold text-slate-200 uppercase tracking-wider text-xs">
              Récapitulatif de commande
            </h2>

            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-bold text-white text-lg">
                  {effectiveDescription || `${siteConfig.displayName} Services`}
                </h3>
                {effectiveType === "SUBSCRIPTION" && (
                  <span
                    className="inline-block mt-1 text-xs px-2.5 py-0.5 rounded-full border font-medium"
                    style={{
                      backgroundColor: `${siteConfig.accentColor}20`,
                      borderColor: `${siteConfig.accentColor}50`,
                      color: siteConfig.accentColor,
                    }}
                  >
                    Abonnement récurrent
                  </span>
                )}
                {effectiveType === "DONATION" && (
                  <span className="inline-block mt-1 text-xs px-2.5 py-0.5 rounded-full bg-amber-950 text-amber-400 border border-amber-800">
                    Don de soutien
                  </span>
                )}
                {effectiveType === "ONE_TIME" && (
                  <span className="inline-block mt-1 text-xs px-2.5 py-0.5 rounded-full bg-slate-900 text-slate-400 border border-slate-800">
                    Paiement unique
                  </span>
                )}
              </div>
              <div className="text-right shrink-0">
                <div className="text-2xl font-extrabold text-white">
                  {effectiveAmount.toFixed(2)} {effectiveCurrency}
                </div>
                {effectiveCurrency !== "HTG" ? (
                  <div className="text-xs text-slate-400">≈ {htgAmount} HTG</div>
                ) : (
                  usdEquivalent && (
                    <div className="text-xs text-slate-400">≈ {usdEquivalent} USD</div>
                  )
                )}
              </div>
            </div>

            <div className="pt-4 border-t border-slate-800/80 space-y-2 text-sm text-slate-400">
              <div className="flex justify-between">
                <span>Sous-total</span>
                <span className="text-white font-medium">
                  {effectiveAmount.toFixed(2)} {effectiveCurrency}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Frais de traitement</span>
                <span className="text-emerald-400 font-medium">Offerts (0.00)</span>
              </div>
              <div className="flex justify-between pt-2 border-t border-slate-800 text-base font-bold text-white">
                <span>Total à régler</span>
                <span style={{ color: siteConfig.accentColor }}>
                  {effectiveAmount.toFixed(2)} {effectiveCurrency}
                </span>
              </div>
            </div>

            <div className="p-4 rounded-xl bg-slate-900/60 border border-slate-800 text-xs text-slate-400 space-y-2">
              <div className="flex items-center gap-2 text-slate-300 font-medium">
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
                Garantie BitTonik Pay-Hub
              </div>
              <p>
                Vos identifiants et coordonnées bancaires sont chiffrés et ne transitent
                jamais en clair. Facturation gérée pour {siteConfig.displayName}.
              </p>
            </div>
          </div>
        </div>

        {/* Right Column: Checkout Form & Provider Selection */}
        <div className="lg:col-span-7">
          <form
            onSubmit={handleCheckout}
            className="glass-panel p-6 sm:p-8 rounded-2xl border border-slate-800 space-y-6"
          >
            <h2 className="text-xl font-bold text-white">Sélectionnez le mode de paiement</h2>

            {signatureInvalidReason && (
              <div className="p-4 rounded-xl bg-rose-950/60 border border-rose-500/50 flex items-start gap-3 text-rose-200 text-sm">
                <AlertCircle className="w-5 h-5 shrink-0 text-rose-400 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-semibold text-rose-300">Lien de paiement non valide</div>
                  <div className="text-xs text-rose-200/90 leading-relaxed">
                    {signatureInvalidReason}
                  </div>
                </div>
              </div>
            )}

            {errorMessage && (
              <div className="p-4 rounded-xl bg-amber-950/50 border border-amber-500/50 flex items-start gap-3 text-amber-200 text-sm shadow-lg shadow-amber-950/20">
                <AlertCircle className="w-5 h-5 shrink-0 text-amber-400 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-semibold text-amber-300">Information de paiement</div>
                  <div className="text-xs text-amber-200/90 leading-relaxed">{errorMessage}</div>
                </div>
              </div>
            )}

            {/* Providers Selection Radios */}
            <div className="space-y-3">
              {/* Stripe */}
              {allowedProviders.includes("STRIPE") && (
                <label
                  onClick={() => {
                    if (!isProviderDisabled("STRIPE")) setSelectedProvider("STRIPE");
                  }}
                  className={`flex items-center justify-between p-4 rounded-xl border transition ${
                    isProviderDisabled("STRIPE")
                      ? "border-slate-800/60 bg-slate-900/20 opacity-50 cursor-not-allowed"
                      : selectedProvider === "STRIPE"
                      ? "border-blue-500 bg-blue-950/20 shadow-md shadow-blue-500/10 cursor-pointer"
                      : "border-slate-800 bg-slate-900/50 hover:border-slate-700 cursor-pointer"
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-5 h-5 rounded-full border flex items-center justify-center ${
                        selectedProvider === "STRIPE" && !isProviderDisabled("STRIPE")
                          ? "border-blue-500 bg-blue-500 text-white"
                          : "border-slate-700 bg-slate-800"
                      }`}
                    >
                      {selectedProvider === "STRIPE" && !isProviderDisabled("STRIPE") && (
                        <Check className="w-3.5 h-3.5" />
                      )}
                    </div>
                    <div>
                      <div className="font-semibold text-white text-sm flex items-center gap-2">
                        <span>Carte Bancaire / Apple Pay / Google Pay</span>
                        {methodsStatus?.STRIPE?.available === false && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-800 text-amber-400 border border-amber-500/30">
                            Maintenance
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-400">
                        Visa, Mastercard, Amex, Apple Pay & Google Pay via Stripe
                      </div>
                    </div>
                  </div>
                  <CreditCard className="w-5 h-5 text-blue-400 shrink-0" />
                </label>
              )}

              {/* PayPal */}
              {allowedProviders.includes("PAYPAL") && (
                <label
                  onClick={() => {
                    if (!isProviderDisabled("PAYPAL")) setSelectedProvider("PAYPAL");
                  }}
                  className={`flex items-center justify-between p-4 rounded-xl border transition ${
                    isProviderDisabled("PAYPAL")
                      ? "border-slate-800/60 bg-slate-900/20 opacity-50 cursor-not-allowed"
                      : selectedProvider === "PAYPAL"
                      ? "border-sky-500 bg-sky-950/20 shadow-md shadow-sky-500/10 cursor-pointer"
                      : "border-slate-800 bg-slate-900/50 hover:border-slate-700 cursor-pointer"
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-5 h-5 rounded-full border flex items-center justify-center ${
                        selectedProvider === "PAYPAL" && !isProviderDisabled("PAYPAL")
                          ? "border-sky-500 bg-sky-500 text-white"
                          : "border-slate-700 bg-slate-800"
                      }`}
                    >
                      {selectedProvider === "PAYPAL" && !isProviderDisabled("PAYPAL") && (
                        <Check className="w-3.5 h-3.5" />
                      )}
                    </div>
                    <div>
                      <div className="font-semibold text-white text-sm flex items-center gap-2">
                        <span>PayPal</span>
                        {methodsStatus?.PAYPAL?.available === false && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-800 text-amber-400 border border-amber-500/30">
                            Maintenance
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-400">
                        Paiement instantané avec votre compte PayPal ou CB
                      </div>
                    </div>
                  </div>
                  <div className="font-bold text-sky-400 text-sm">PayPal</div>
                </label>
              )}

              {/* MonCash (Haiti) */}
              {allowedProviders.includes("MONCASH") && (
                <label
                  onClick={() => {
                    if (!isProviderDisabled("MONCASH")) setSelectedProvider("MONCASH");
                  }}
                  className={`flex items-center justify-between p-4 rounded-xl border transition ${
                    isProviderDisabled("MONCASH")
                      ? "border-slate-800/60 bg-slate-900/20 opacity-50 cursor-not-allowed"
                      : selectedProvider === "MONCASH"
                      ? "border-red-500 bg-red-950/20 shadow-md shadow-red-500/10 cursor-pointer"
                      : "border-slate-800 bg-slate-900/50 hover:border-slate-700 cursor-pointer"
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-5 h-5 rounded-full border flex items-center justify-center ${
                        selectedProvider === "MONCASH" && !isProviderDisabled("MONCASH")
                          ? "border-red-500 bg-red-500 text-white"
                          : "border-slate-700 bg-slate-800"
                      }`}
                    >
                      {selectedProvider === "MONCASH" && !isProviderDisabled("MONCASH") && (
                        <Check className="w-3.5 h-3.5" />
                      )}
                    </div>
                    <div>
                      <div className="font-semibold text-white text-sm flex items-center gap-2">
                        <span>MonCash (Haïti - Digicel)</span>
                        {methodsStatus?.MONCASH?.available === false && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-800 text-amber-400 border border-amber-500/30">
                            Maintenance
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-400">
                        Paiement Mobile Money en HTG ({htgAmount} HTG)
                      </div>
                    </div>
                  </div>
                  <Smartphone className="w-5 h-5 text-red-400 shrink-0" />
                </label>
              )}
            </div>

            {/* Customer Information */}
            <div className="space-y-4 pt-4 border-t border-slate-800">
              <h3 className="text-sm font-semibold text-slate-300">Coordonnées du client</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1">
                    Nom complet
                  </label>
                  <input
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Ex: Jean Dupont"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white placeholder-slate-500 text-sm focus:outline-none focus:border-blue-500 transition"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1">
                    Email de facturation *
                  </label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="jean@exemple.com"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white placeholder-slate-500 text-sm focus:outline-none focus:border-blue-500 transition"
                  />
                </div>
              </div>
            </div>

            {/* Dynamic Submit Button */}
            <button
              type="submit"
              disabled={loading || Boolean(signatureInvalidReason) || !anyMethodAvailable}
              style={{
                background: `linear-gradient(135deg, ${siteConfig.accentColor}, #2563eb)`,
              }}
              className="w-full py-4 rounded-xl font-bold text-white text-base shadow-lg transition active:scale-[0.99] disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              {loading ? (
                <>
                  <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                  <span>Connexion à {selectedProvider}...</span>
                </>
              ) : (
                <>
                  <span>
                    Payer {effectiveAmount.toFixed(2)} {effectiveCurrency}{" "}
                    {selectedProvider === "MONCASH" && effectiveCurrency !== "HTG"
                      ? `(${htgAmount} HTG)`
                      : selectedProvider !== "MONCASH" && effectiveCurrency === "HTG" && usdEquivalent
                      ? `(≈ ${usdEquivalent} USD)`
                      : ""}
                  </span>
                  <ArrowRight className="w-5 h-5" />
                </>
              )}
            </button>

            <div className="text-center text-xs text-slate-500 space-y-1">
              <div>Transaction sécurisée par BitTonik Pay-Hub pour {siteConfig.displayName}.</div>
              <div>
                En confirmant ce paiement, vous acceptez nos{" "}
                <Link href="/terms" target="_blank" className="underline hover:text-amber-400">
                  Conditions Générales & Politique de Change
                </Link>
                .
              </div>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

export default function CheckoutPage() {
  return (
    <Suspense
      fallback={
        <div className="flex-1 flex items-center justify-center p-12">
          <div className="text-center space-y-4">
            <div className="w-10 h-10 border-4 border-blue-500 border-t-transparent rounded-full animate-spin mx-auto"></div>
            <p className="text-sm text-slate-400">Chargement de la session de paiement...</p>
          </div>
        </div>
      }
    >
      <CheckoutContent />
    </Suspense>
  );
}
