"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import {
  Calendar,
  PlusCircle,
  Search,
  MessageCircle,
  Copy,
  Check,
  RefreshCw,
  Clock,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  ExternalLink,
  ShieldAlert,
  DollarSign,
  FileText,
  User,
  Lock,
  KeyRound,
  LogOut,
  Eye,
  EyeOff,
  ShieldCheck,
  Edit2,
  Trash2,
  Mail,
  Send,
  Share2,
  Sparkles,
  Percent,
  Sliders,
  TrendingUp,
} from "lucide-react";

interface NotificationBundle {
  whatsappUrl: string;
  whatsappText: string;
  emailSubject: string;
  emailBody: string;
  mailtoUrl: string;
}

interface Contract {
  id: string;
  contractNumber: string;
  serviceName: string;
  serviceDescription?: string;
  sourceSite: string;
  clientName: string;
  clientEmail: string;
  clientPhone?: string;
  amount: number;
  currency: string;
  billingCycle: string;
  startDate?: string;
  nextDueDate: string;
  status: "ACTIVE" | "PENDING_RENEWAL" | "GRACE_PERIOD" | "SUSPENDED" | "CANCELLED";
  gracePeriodDays: number;
  reminderDaysBefore?: number;
  latestUnpaidInvoice?: {
    id: string;
    invoiceNumber: string;
    amount: number;
    currency: string;
    dueDate: string;
    paymentUrl: string;
    whatsappUrl: string;
    notifications?: {
      serviceStart: NotificationBundle;
      renewalDue: NotificationBundle;
      gracePeriod: NotificationBundle;
      paymentConfirmation?: NotificationBundle;
    };
  } | null;
}

interface Invoice {
  id: string;
  contractId?: string;
  invoiceNumber: string;
  serviceName: string;
  sourceSite: string;
  clientName: string;
  clientEmail: string;
  clientPhone?: string;
  amount: number;
  currency: string;
  dueDate: string;
  status: "DRAFT" | "UNPAID" | "PAID" | "OVERDUE" | "CANCELLED";
  paymentUrl: string;
  whatsappUrl: string;
  paidAt?: string;
  notifications?: {
    serviceStart: NotificationBundle;
    renewalDue: NotificationBundle;
    gracePeriod: NotificationBundle;
    paymentConfirmation?: NotificationBundle;
  };
}

export default function RecurringServicesPage() {
  // Admin Auth State
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);
  const [adminKeyInput, setAdminKeyInput] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authenticating, setAuthenticating] = useState(false);

  const [contracts, setContracts] = useState<Contract[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filterStatus, setFilterStatus] = useState<string>("ALL");
  const [activeTab, setActiveTab] = useState<"contracts" | "invoices" | "currency" | "emails">("contracts");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Email & Automatic Reminders State
  const [emailConfig, setEmailConfig] = useState<any>({
    enabled: true,
    routingMode: "PRIMARY_FIRST",
    fromName: "Blessed Wing Technology (BWT)",
    fromEmail: "",
    replyToEmail: "",
    bccAdminEmail: "",
    defaultReminderDaysBefore: 5,
    autoSendServiceStart: true,
    autoSendRenewalReminder: true,
    autoSendGraceReminder: true,
    autoSendSuspensionNotice: true,
    autoSendPaymentReceipt: true,
    primaryEnabled: true,
    primaryHost: "mail.bittonik.com",
    primaryPort: 587,
    primarySecure: false,
    primaryUser: "",
    primaryPass: "",
    primaryAllowSelfSigned: true,
    gmailEnabled: true,
    gmailUser: "",
    gmailAppPassword: "",
    isReadyToSend: false,
  });
  const [schedulerState, setSchedulerState] = useState<any>(null);
  const [emailSaving, setEmailSaving] = useState(false);
  const [emailTesting, setEmailTesting] = useState(false);
  const [runningCronNow, setRunningCronNow] = useState(false);
  const [dnsDiagnosing, setDnsDiagnosing] = useState(false);
  const [dnsAuditResult, setDnsAuditResult] = useState<any>(null);
  const [testEmailTarget, setTestEmailTarget] = useState("");
  const [emailFeedback, setEmailFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [sendingDirectEmail, setSendingDirectEmail] = useState(false);
  const [directEmailStatus, setDirectEmailStatus] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Currency Management State
  const [currencyData, setCurrencyData] = useState<{
    liveRate: number;
    effectiveRate: number;
    config: {
      manualOverride: boolean;
      manualRate: number;
      marginPercent: number;
      updatedAt?: string;
      updatedBy?: string;
    };
  } | null>(null);
  const [currencyLoading, setCurrencyLoading] = useState(false);
  const [currencySaving, setCurrencySaving] = useState(false);
  const [currencySuccess, setCurrencySuccess] = useState<string | null>(null);
  const [currencyError, setCurrencyError] = useState<string | null>(null);
  const [currencyForm, setCurrencyForm] = useState({
    manualOverride: false,
    manualRate: "135.00",
    marginPercent: "5.0",
  });

  // Modal State: Create
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [formData, setFormData] = useState({
    serviceName: "",
    serviceDescription: "",
    sourceSite: "BWT",
    clientName: "",
    clientEmail: "",
    clientPhone: "",
    amount: "15.00",
    currency: "USD",
    billingCycle: "MONTHLY",
    startDate: new Date().toISOString().slice(0, 10),
    firstDueDate: new Date().toISOString().slice(0, 10),
    reminderDaysBefore: "5",
    gracePeriodDays: "3",
    sendWelcomeEmail: true,
  });

  // Modal State: Edit Contract
  const [editingContract, setEditingContract] = useState<Contract | null>(null);
  const [editFormData, setEditFormData] = useState({
    serviceName: "",
    serviceDescription: "",
    clientName: "",
    clientEmail: "",
    clientPhone: "",
    amount: "0",
    currency: "USD",
    billingCycle: "MONTHLY",
    nextDueDate: "",
    status: "ACTIVE",
    reminderDaysBefore: "5",
    gracePeriodDays: "3",
  });
  const [updating, setUpdating] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Modal State: Delete Contract
  const [deletingContract, setDeletingContract] = useState<Contract | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Modal State: Communication / Relance
  const [commModalData, setCommModalData] = useState<{
    contract: Contract;
    invoice: any;
  } | null>(null);
  const [commType, setCommType] = useState<
    "serviceStart" | "renewalDue" | "gracePeriod" | "paymentConfirmation"
  >("serviceStart");
  const [commChannel, setCommChannel] = useState<"whatsapp" | "email">("whatsapp");

  const getAuthHeaders = (): Record<string, string> => {
    if (typeof window === "undefined") return {};
    const key = localStorage.getItem("payhub_admin_key");
    const token = localStorage.getItem("payhub_admin_token");
    const headers: Record<string, string> = {};
    if (key) headers["x-admin-key"] = key;
    if (token) headers["Authorization"] = `Bearer ${token}`;
    return headers;
  };

  const checkAuth = async () => {
    try {
      const headers = getAuthHeaders();
      const res = await fetch("/api/admin/check", { headers }).then((r) => r.json());
      if (res.authenticated) {
        setIsAuthenticated(true);
        fetchData();
        return;
      }

      // If check failed, try re-authenticating silently if key exists in localStorage
      const storedKey = typeof window !== "undefined" ? localStorage.getItem("payhub_admin_key") : null;
      if (storedKey) {
        const loginRes = await fetch("/api/admin/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: storedKey }),
        }).then((r) => r.json());

        if (loginRes.success) {
          if (typeof window !== "undefined" && loginRes.token) {
            localStorage.setItem("payhub_admin_token", loginRes.token);
          }
          setIsAuthenticated(true);
          fetchData();
          return;
        }
      }

      setIsAuthenticated(false);
      setLoading(false);
    } catch {
      setIsAuthenticated(false);
      setLoading(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthenticating(true);
    setAuthError(null);

    try {
      const cleanKey = adminKeyInput.trim();
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: cleanKey }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Clé d'administration invalide");
      }

      if (typeof window !== "undefined") {
        localStorage.setItem("payhub_admin_key", cleanKey);
        if (data.token) localStorage.setItem("payhub_admin_token", data.token);
      }

      setIsAuthenticated(true);
      setAdminKeyInput("");
      fetchData();
    } catch (err: any) {
      setAuthError(err.message || "Erreur de connexion");
    } finally {
      setAuthenticating(false);
    }
  };

  const handleLogout = async () => {
    try {
      if (typeof window !== "undefined") {
        localStorage.removeItem("payhub_admin_key");
        localStorage.removeItem("payhub_admin_token");
      }
      await fetch("/api/admin/logout", { method: "POST" });
    } finally {
      setIsAuthenticated(false);
      setContracts([]);
      setInvoices([]);
    }
  };

  const fetchCurrencyData = async () => {
    setCurrencyLoading(true);
    try {
      const res = await fetch("/api/admin/currency", { headers: getAuthHeaders() }).then((r) => r.json());
      if (res.success) {
        setCurrencyData(res);
        setCurrencyForm({
          manualOverride: res.config?.manualOverride ?? false,
          manualRate: String(res.config?.manualRate ?? "135.00"),
          marginPercent: String(res.config?.marginPercent ?? "5.0"),
        });
      }
    } catch (err) {
      console.error("Failed to load currency settings:", err);
    } finally {
      setCurrencyLoading(false);
    }
  };

  const saveCurrencyConfig = async (isReset = false) => {
    setCurrencySaving(true);
    setCurrencySuccess(null);
    setCurrencyError(null);
    try {
      const body = isReset
        ? { action: "reset", adminEmail: "Admin BWT" }
        : {
            manualOverride: currencyForm.manualOverride,
            manualRate: parseFloat(currencyForm.manualRate),
            marginPercent: parseFloat(currencyForm.marginPercent),
            adminEmail: "Admin BWT",
          };

      const res = await fetch("/api/admin/currency", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify(body),
      });

      const data = await res.json();
      if (data.success) {
        setCurrencyData(data);
        setCurrencyForm({
          manualOverride: data.config?.manualOverride ?? false,
          manualRate: String(data.config?.manualRate ?? "135.00"),
          marginPercent: String(data.config?.marginPercent ?? "5.0"),
        });
        setCurrencySuccess(data.message || "Paramètres enregistrés avec succès !");
        setTimeout(() => setCurrencySuccess(null), 4000);
      } else {
        setCurrencyError(data.error || "Erreur de mise à jour");
      }
    } catch (err: any) {
      setCurrencyError(err?.message || "Erreur de connexion");
    } finally {
      setCurrencySaving(false);
    }
  };

  const fetchEmailConfigData = async () => {
    try {
      const res = await fetch("/api/admin/email", { headers: getAuthHeaders() }).then((r) =>
        r.json()
      );
      if (res.success && res.config) {
        setEmailConfig(res.config);
        setSchedulerState(res.scheduler || null);
      }
    } catch (err) {
      console.error("Failed to load email settings:", err);
    }
  };

  const saveEmailSettings = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setEmailSaving(true);
    setEmailFeedback(null);
    try {
      const res = await fetch("/api/admin/email", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ config: emailConfig }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Erreur lors de l'enregistrement SMTP");
      }
      setEmailConfig(data.config);
      setEmailFeedback({ type: "success", text: data.message || "Paramètres SMTP enregistrés !" });
    } catch (err: any) {
      setEmailFeedback({ type: "error", text: err?.message || "Erreur réseau" });
    } finally {
      setEmailSaving(false);
    }
  };

  const handleSendTestEmail = async (forceTransport: "AUTO" | "PRIMARY" | "GMAIL" = "AUTO") => {
    if (!testEmailTarget.trim()) {
      setEmailFeedback({ type: "error", text: "Veuillez saisir une adresse email destinataire pour le test." });
      return;
    }
    setEmailTesting(true);
    setEmailFeedback(null);
    try {
      // Save latest unsaved inputs first so testing uses what's on screen
      await fetch("/api/admin/email", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ config: emailConfig }),
      });

      const res = await fetch("/api/admin/email", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({
          action: "test",
          testEmail: testEmailTarget.trim(),
          forceTransport,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Échec du test SMTP");
      }
      await fetchEmailConfigData();
      setEmailFeedback({ type: "success", text: data.message });
    } catch (err: any) {
      setEmailFeedback({ type: "error", text: err?.message || "Échec du test SMTP" });
    } finally {
      setEmailTesting(false);
    }
  };

  const handleRunDnsDiagnosis = async () => {
    setDnsDiagnosing(true);
    try {
      const res = await fetch("/api/admin/email", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ action: "diagnose" }),
      });
      const data = await res.json();
      if (data.success) {
        setDnsAuditResult(data);
      }
    } catch {
      // ignore
    } finally {
      setDnsDiagnosing(false);
    }
  };

  const handleRunCronCheckNow = async () => {
    setRunningCronNow(true);
    setEmailFeedback(null);
    try {
      const res = await fetch("/api/admin/email", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ action: "run_check" }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Erreur lors de la vérification");
      }
      setSchedulerState(data.scheduler || null);
      const s = data.summary || {};
      const errNote =
        Array.isArray(s.emailErrors) && s.emailErrors.length > 0
          ? ` | Erreurs SMTP : ${s.emailErrors.join("; ")}`
          : "";
      setEmailFeedback({
        type: Array.isArray(s.emailErrors) && s.emailErrors.length > 0 ? "error" : "success",
        text: `Vérification terminée : ${s.checkedContracts ?? 0} contrat(s) analysé(s), ${
          s.renewalEmailsSent ?? 0
        } préavis J-X envoyé(s), ${s.graceEmailsSent ?? 0} rappel(s) de grâce envoyé(s), ${
          s.suspensionEmailsSent ?? 0
        } avis de suspension envoyé(s)${errNote}.`,
      });
      await fetchData();
    } catch (err: any) {
      setEmailFeedback({ type: "error", text: err?.message || "Erreur lors de la vérification" });
    } finally {
      setRunningCronNow(false);
    }
  };

  const handleSendDirectClientEmail = async (invoiceId: string) => {
    setSendingDirectEmail(true);
    setDirectEmailStatus(null);
    try {
      const res = await fetch("/api/recurring/reminders", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({
          invoiceId,
          channel: "EMAIL",
          messageType: commType,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Échec de l'envoi d'email");
      }
      setDirectEmailStatus({ type: "success", text: data.message });
      fetchData();
    } catch (err: any) {
      setDirectEmailStatus({
        type: "error",
        text: err?.message || "Impossible d'envoyer l'email.",
      });
    } finally {
      setSendingDirectEmail(false);
    }
  };

  const safeFetchJson = async (url: string, init?: RequestInit) => {
    const res = await fetch(url, init);
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      throw new Error(
        res.status === 502 || res.status === 503 || res.status === 504
          ? `Serveur en cours de redémarrage (HTTP ${res.status})`
          : `Réponse inattendue du serveur sur ${url} (HTTP ${res.status})`
      );
    }
    return { status: res.status, ok: res.ok, data: json };
  };

  const fetchData = async (isAutoRetry = false) => {
    setLoading(true);
    if (!isAutoRetry) setLoadError(null);

    try {
      const headers = getAuthHeaders();
      const [contractsRes, invoicesRes] = await Promise.allSettled([
        safeFetchJson("/api/recurring/services", { headers, cache: "no-store" }),
        safeFetchJson("/api/recurring/invoices", { headers, cache: "no-store" }),
        fetchCurrencyData(),
        fetchEmailConfigData(),
      ]);

      const errors: string[] = [];
      let shouldAutoRetry = false;

      if (contractsRes.status === "fulfilled") {
        const { status, data } = contractsRes.value;
        if (status === 401) {
          setIsAuthenticated(false);
          return;
        }
        if (data?.success) {
          setContracts(data.contracts || []);
        } else {
          errors.push(data?.error || `Erreur contrats (HTTP ${status})`);
          if (status >= 500) shouldAutoRetry = true;
        }
      } else {
        errors.push(contractsRes.reason?.message || "Impossible de charger les contrats");
        shouldAutoRetry = true;
      }

      if (invoicesRes.status === "fulfilled") {
        const { status, data } = invoicesRes.value;
        if (data?.success) {
          setInvoices(data.invoices || []);
        } else if (status !== 401) {
          errors.push(data?.error || `Erreur factures (HTTP ${status})`);
        }
      } else {
        errors.push(invoicesRes.reason?.message || "Impossible de charger les factures");
        shouldAutoRetry = true;
      }

      if (errors.length > 0) {
        setLoadError(errors[0]);
        if (shouldAutoRetry && !isAutoRetry) {
          setTimeout(() => {
            fetchData(true);
          }, 2500);
        }
      } else {
        setLoadError(null);
      }
    } catch (err: any) {
      console.error("Failed to load recurring services:", err);
      setLoadError(err?.message || "Erreur lors du chargement des données.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    checkAuth();
  }, []);

  const formatUserFriendlyError = (err: any) => {
    const msg = String(err?.message || err || "");
    if (
      msg.includes("Failed to fetch") ||
      msg.includes("ERR_CONNECTION_TIMED_OUT") ||
      msg.includes("timed out") ||
      msg.includes("NetworkError") ||
      msg.includes("Load failed")
    ) {
      return "Délai réseau dépassé ou micro-coupure internet. Veuillez vérifier votre connexion et cliquer à nouveau sur Enregistrer.";
    }
    return msg || "Erreur inconnue";
  };

  const handleCreateContract = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setFormError(null);

    try {
      const res = await fetch("/api/recurring/services", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({
          ...formData,
          amount: parseFloat(formData.amount),
          reminderDaysBefore: parseInt(formData.reminderDaysBefore, 10) || 5,
          gracePeriodDays: parseInt(formData.gracePeriodDays, 10) || 3,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Erreur lors de la création du contrat");
      }

      setShowCreateModal(false);
      setFormData({
        serviceName: "",
        serviceDescription: "",
        sourceSite: "BWT",
        clientName: "",
        clientEmail: "",
        clientPhone: "",
        amount: "15.00",
        currency: "USD",
        billingCycle: "MONTHLY",
        startDate: new Date().toISOString().slice(0, 10),
        firstDueDate: new Date().toISOString().slice(0, 10),
        reminderDaysBefore: String(emailConfig?.defaultReminderDaysBefore || 5),
        gracePeriodDays: "3",
        sendWelcomeEmail: true,
      });
      fetchData();
    } catch (err: any) {
      setFormError(formatUserFriendlyError(err));
    } finally {
      setCreating(false);
    }
  };

  const openEditModal = (contract: Contract) => {
    setEditingContract(contract);
    setEditError(null);
    setEditFormData({
      serviceName: contract.serviceName,
      serviceDescription: contract.serviceDescription || "",
      clientName: contract.clientName,
      clientEmail: contract.clientEmail,
      clientPhone: contract.clientPhone || "",
      amount: String(contract.amount),
      currency: contract.currency,
      billingCycle: contract.billingCycle,
      nextDueDate: contract.nextDueDate ? contract.nextDueDate.slice(0, 10) : "",
      status: contract.status,
      reminderDaysBefore: String(contract.reminderDaysBefore || emailConfig?.defaultReminderDaysBefore || 5),
      gracePeriodDays: String(contract.gracePeriodDays ?? 3),
    });
  };

  const handleUpdateContract = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingContract) return;
    setUpdating(true);
    setEditError(null);

    try {
      const res = await fetch("/api/recurring/services", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({
          id: editingContract.id,
          serviceName: editFormData.serviceName,
          serviceDescription: editFormData.serviceDescription,
          clientName: editFormData.clientName,
          clientEmail: editFormData.clientEmail,
          clientPhone: editFormData.clientPhone || null,
          amount: parseFloat(editFormData.amount),
          currency: editFormData.currency,
          billingCycle: editFormData.billingCycle,
          nextDueDate: editFormData.nextDueDate,
          status: editFormData.status,
          reminderDaysBefore: parseInt(editFormData.reminderDaysBefore, 10) || 5,
          gracePeriodDays: parseInt(editFormData.gracePeriodDays, 10) || 3,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Erreur lors de la mise à jour");
      }

      setEditingContract(null);
      fetchData();
    } catch (err: any) {
      setEditError(formatUserFriendlyError(err));
    } finally {
      setUpdating(false);
    }
  };

  const handleDeleteContract = async () => {
    if (!deletingContract) return;
    setDeleting(true);

    try {
      const res = await fetch(`/api/recurring/services?id=${deletingContract.id}`, {
        method: "DELETE",
        headers: getAuthHeaders(),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Erreur lors de la suppression");
      }

      setDeletingContract(null);
      fetchData();
    } catch (err: any) {
      alert(err.message || "Impossible de supprimer ce contrat");
    } finally {
      setDeleting(false);
    }
  };

  const handleGenerateInvoice = async (contractId: string) => {
    try {
      const res = await fetch("/api/recurring/invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ contractId }),
      });
      const data = await res.json();
      if (data.success) {
        fetchData();
      } else {
        alert(data.error || "Impossible de générer la facture");
      }
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleMarkPaid = async (
    invoiceId: string,
    clientName: string,
    amount: number,
    currency: string,
    contract?: Contract
  ) => {
    const ok = window.confirm(
      `Confirmer l'encaissement direct (Cash / Virement) de ${amount.toFixed(2)} ${currency} pour ${clientName} ?\n\n` +
      `Cette action va :\n` +
      `1. Marquer la facture comme RÉGLÉE\n` +
      `2. Renouveler l'abonnement et calculer automatiquement la prochaine échéance\n` +
      `3. Réactiver le service (si suspendu)\n` +
      `4. Préparer le reçu de paiement à transmettre par Email ou WhatsApp.`
    );
    if (!ok) return;

    try {
      const res = await fetch("/api/recurring/invoices", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ invoiceId, action: "MARK_PAID" }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Erreur lors de l'encaissement");
      }

      await fetchData();

      const matchingContract =
        contract || contracts.find((c) => c.id === data.invoice?.contractId);

      if (matchingContract) {
        setDirectEmailStatus(
          data.receiptEmailSent
            ? {
                type: "success",
                text: `Reçu officiel déjà expédié automatiquement par email à ${matchingContract.clientEmail}.`,
              }
            : null
        );
        setCommModalData({
          contract: matchingContract,
          invoice: data.invoice,
        });
        setCommType("paymentConfirmation");
      }
    } catch (err: any) {
      alert(err.message || "Erreur lors de l'encaissement");
    }
  };

  const openCommModal = (
    contract: Contract,
    invoice?: any,
    defaultType?: "serviceStart" | "renewalDue" | "gracePeriod" | "paymentConfirmation"
  ) => {
    const targetInvoice = invoice || contract.latestUnpaidInvoice;
    if (!targetInvoice) {
      handleGenerateInvoice(contract.id);
      return;
    }
    setDirectEmailStatus(null);
    setCommModalData({
      contract,
      invoice: targetInvoice,
    });
    setCommType(
      defaultType ||
        (targetInvoice.status === "PAID"
          ? "paymentConfirmation"
          : contract.status === "GRACE_PERIOD"
          ? "gracePeriod"
          : contract.status === "PENDING_RENEWAL"
          ? "renewalDue"
          : "serviceStart")
    );
  };

  const copyToClipboard = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2500);
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "ACTIVE":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-950 text-emerald-400 border border-emerald-800">
            <CheckCircle2 className="w-3 h-3" />
            Actif
          </span>
        );
      case "PENDING_RENEWAL":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-950 text-blue-400 border border-blue-800">
            <Clock className="w-3 h-3" />À renouveler
          </span>
        );
      case "GRACE_PERIOD":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-950 text-amber-400 border border-amber-800">
            <AlertTriangle className="w-3 h-3" />
            Grâce
          </span>
        );
      case "SUSPENDED":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-rose-950 text-rose-400 border border-rose-800">
            <XCircle className="w-3 h-3" />
            Suspendu
          </span>
        );
      case "CANCELLED":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-900 text-slate-400 border border-slate-800">
            Annulé
          </span>
        );
      case "PAID":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-950 text-emerald-400 border border-emerald-800">
            <CheckCircle2 className="w-3 h-3" />
            Réglée
          </span>
        );
      case "UNPAID":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-950 text-amber-400 border border-amber-800">
            <Clock className="w-3 h-3" />
            En attente
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-900 text-slate-400 border border-slate-800">
            {status}
          </span>
        );
    }
  };

  const filteredContracts = contracts.filter((c) => {
    const matchesSearch =
      c.clientName.toLowerCase().includes(search.toLowerCase()) ||
      c.clientEmail.toLowerCase().includes(search.toLowerCase()) ||
      c.serviceName.toLowerCase().includes(search.toLowerCase()) ||
      c.contractNumber.toLowerCase().includes(search.toLowerCase());

    const matchesStatus = filterStatus === "ALL" || c.status === filterStatus;
    return matchesSearch && matchesStatus;
  });

  if (isAuthenticated === null) {
    return (
      <div className="flex-1 flex items-center justify-center p-16 min-h-[70vh]">
        <div className="text-center space-y-3">
          <div className="w-10 h-10 border-4 border-blue-500 border-t-transparent rounded-full animate-spin mx-auto"></div>
          <p className="text-xs text-slate-400">Connexion sécurisée à l&apos;administration Pay-Hub...</p>
        </div>
      </div>
    );
  }

  // Lock Screen if not authenticated
  if (isAuthenticated === false) {
    return (
      <div className="py-20 px-4 sm:px-6 lg:px-8 max-w-md mx-auto w-full flex flex-col items-center justify-center min-h-[70vh]">
        <div className="glass-panel p-8 rounded-3xl border border-slate-800 w-full space-y-6 shadow-2xl">
          <div className="text-center space-y-2">
            <div className="w-14 h-14 rounded-2xl bg-blue-600/10 border border-blue-500/20 text-blue-400 flex items-center justify-center mx-auto shadow-inner">
              <Lock className="w-7 h-7" />
            </div>
            <h2 className="text-2xl font-black text-white">Espace Administrateur</h2>
            <p className="text-xs text-slate-400">
              Veuillez saisir votre clé d&apos;administration Pay-Hub pour gérer les contrats et relances.
            </p>
          </div>

          {authError && (
            <div className="p-3.5 rounded-xl bg-rose-950/80 border border-rose-800 text-rose-200 text-xs text-center flex items-center justify-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{authError}</span>
            </div>
          )}

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Clé d&apos;Administration
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
                <input
                  type={showPassword ? "text" : "password"}
                  required
                  value={adminKeyInput}
                  onChange={(e) => setAdminKeyInput(e.target.value)}
                  placeholder="Entrez votre mot de passe admin..."
                  className="w-full pl-9 pr-10 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white placeholder-slate-500 text-sm focus:outline-none focus:border-blue-500 transition"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-3 text-slate-400 hover:text-white"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={authenticating}
              className="w-full py-3 rounded-xl font-bold text-white bg-blue-600 hover:bg-blue-700 transition shadow-lg shadow-blue-500/20 flex items-center justify-center gap-2 text-sm disabled:opacity-50"
            >
              {authenticating ? (
                <>
                  <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                  <span>Vérification...</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="w-4 h-4" />
                  <span>Déverrouiller l&apos;Administration</span>
                </>
              )}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="py-10 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto w-full space-y-8">
      {/* Top Banner & Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-800/80 pb-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-white flex items-center gap-3">
            <span>Abonnements & Services Récurrents</span>
            <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-blue-950 text-blue-400 border border-blue-800">
              Multi-Satellites
            </span>
          </h1>
          <p className="text-slate-400 text-sm mt-1">
            Gestion des contrats, hébergements Blessed Wing Technology (BWT), modifications & relances 1-clic.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={() => fetchData(false)}
            disabled={loading}
            className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-300 hover:text-white hover:bg-slate-800 transition"
            title="Rafraîchir"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          </button>
          <button
            onClick={() => setShowCreateModal(true)}
            className="px-4 py-2.5 rounded-xl font-bold text-white bg-blue-600 hover:bg-blue-700 transition shadow-lg shadow-blue-500/20 flex items-center gap-2 text-sm"
          >
            <PlusCircle className="w-4 h-4" />
            <span>Nouveau Service</span>
          </button>
          <button
            onClick={handleLogout}
            className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-400 hover:text-rose-400 hover:bg-rose-950/50 hover:border-rose-800/80 transition"
            title="Déconnexion Administrateur"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>

      {loadError && (
        <div className="p-4 rounded-2xl bg-rose-950/70 border border-rose-700/60 text-rose-200 text-xs flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>
              <strong>Diagnostic API :</strong> {loadError}
            </span>
          </div>
          <button
            type="button"
            onClick={() => fetchData(false)}
            className="px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold transition"
          >
            Réessayer maintenant
          </button>
        </div>
      )}

      {/* KPI Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="glass-panel p-5 rounded-2xl border border-slate-800 space-y-1">
          <div className="text-xs font-medium text-slate-400 uppercase tracking-wider">Contrats Actifs</div>
          <div className="text-2xl font-extrabold text-white">
            {contracts.filter((c) => c.status === "ACTIVE").length}
          </div>
          <div className="text-xs text-slate-500">Services hébergés & souscrits</div>
        </div>

        <div className="glass-panel p-5 rounded-2xl border border-slate-800 space-y-1">
          <div className="text-xs font-medium text-amber-400 uppercase tracking-wider">À Relancer (Échéances)</div>
          <div className="text-2xl font-extrabold text-amber-400">
            {contracts.filter((c) => c.status === "PENDING_RENEWAL" || c.status === "GRACE_PERIOD").length}
          </div>
          <div className="text-xs text-slate-500">Prêts pour relance WhatsApp & Email</div>
        </div>

        <div className="glass-panel p-5 rounded-2xl border border-slate-800 space-y-1">
          <div className="text-xs font-medium text-rose-400 uppercase tracking-wider">Services Suspendus</div>
          <div className="text-2xl font-extrabold text-rose-400">
            {contracts.filter((c) => c.status === "SUSPENDED").length}
          </div>
          <div className="text-xs text-slate-500">Grâce expirée sans paiement</div>
        </div>

        <div className="glass-panel p-5 rounded-2xl border border-slate-800 space-y-1">
          <div className="text-xs font-medium text-emerald-400 uppercase tracking-wider">Factures Réglées</div>
          <div className="text-2xl font-extrabold text-emerald-400">
            {invoices.filter((i) => i.status === "PAID").length}
          </div>
          <div className="text-xs text-slate-500">Renouvellements confirmés</div>
        </div>
      </div>

      {/* Navigation Tabs & Search Controls */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="flex flex-wrap p-1 rounded-2xl bg-slate-900 border border-slate-800 w-full sm:w-auto gap-1">
          <button
            onClick={() => setActiveTab("contracts")}
            className={`px-4 py-2 rounded-xl text-sm font-semibold transition ${
              activeTab === "contracts"
                ? "bg-blue-600 text-white shadow-md shadow-blue-500/20"
                : "text-slate-400 hover:text-white"
            }`}
          >
            Services & Contrats ({contracts.length})
          </button>
          <button
            onClick={() => setActiveTab("invoices")}
            className={`px-4 py-2 rounded-xl text-sm font-semibold transition ${
              activeTab === "invoices"
                ? "bg-blue-600 text-white shadow-md shadow-blue-500/20"
                : "text-slate-400 hover:text-white"
            }`}
          >
            Factures & Liens ({invoices.length})
          </button>
          <button
            onClick={() => setActiveTab("currency")}
            className={`px-4 py-2 rounded-xl text-sm font-semibold transition flex items-center gap-2 ${
              activeTab === "currency"
                ? "bg-amber-600 text-white shadow-md shadow-amber-500/20"
                : "text-slate-400 hover:text-amber-400"
            }`}
          >
            <span>💱 Taux HTG / MonCash</span>
            {currencyData?.config?.manualOverride ? (
              <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded-full bg-amber-400/20 text-amber-300 border border-amber-400/30">
                Fixé ({currencyData.effectiveRate} HTG)
              </span>
            ) : currencyData?.effectiveRate ? (
              <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-slate-800 text-slate-300">
                {currencyData.effectiveRate} HTG
              </span>
            ) : null}
          </button>
          <button
            onClick={() => setActiveTab("emails")}
            className={`px-4 py-2 rounded-xl text-sm font-semibold transition flex items-center gap-2 ${
              activeTab === "emails"
                ? "bg-emerald-600 text-white shadow-md shadow-emerald-500/20"
                : "text-slate-400 hover:text-emerald-400"
            }`}
          >
            <Mail className="w-4 h-4" />
            <span>Emails & Rappels Auto</span>
            {emailConfig?.isReadyToSend ? (
              <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded-full bg-emerald-400/20 text-emerald-300 border border-emerald-400/30">
                Actif
              </span>
            ) : (
              <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/30">
                À configurer
              </span>
            )}
          </button>
        </div>

        <div className="flex items-center gap-3 w-full sm:w-auto">
          {activeTab === "contracts" || activeTab === "invoices" ? (
            <>
              <div className="relative flex-1 sm:w-64">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Rechercher client, service, BWT..."
                  className="w-full pl-9 pr-3.5 py-2 rounded-xl bg-slate-900 border border-slate-800 text-white placeholder-slate-500 text-sm focus:outline-none focus:border-blue-500 transition"
                />
              </div>

              {activeTab === "contracts" && (
                <select
                  value={filterStatus}
                  onChange={(e) => setFilterStatus(e.target.value)}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                >
                  <option value="ALL">Tous statuts</option>
                  <option value="ACTIVE">Actifs</option>
                  <option value="PENDING_RENEWAL">À renouveler</option>
                  <option value="GRACE_PERIOD">Période de grâce</option>
                  <option value="SUSPENDED">Suspendus</option>
                </select>
              )}
            </>
          ) : (
            <button
              onClick={fetchCurrencyData}
              disabled={currencyLoading}
              className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white text-sm font-semibold transition flex items-center gap-2"
            >
              <RefreshCw className={`w-4 h-4 ${currencyLoading ? "animate-spin text-amber-400" : ""}`} />
              <span>Actualiser les taux</span>
            </button>
          )}
        </div>
      </div>

      {/* Contracts Tab Content */}
      {activeTab === "contracts" && (
        <div className="glass-panel rounded-2xl border border-slate-800 overflow-hidden shadow-xl">
          {filteredContracts.length === 0 ? (
            <div className="p-12 text-center text-slate-400 space-y-3">
              <Calendar className="w-12 h-12 text-slate-600 mx-auto" />
              <div className="text-base font-semibold text-slate-300">Aucun contrat trouvé</div>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                Créez votre premier contrat de service (ex: Hébergement Blessed Wing Technology) en cliquant sur &quot;Nouveau Service&quot;.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-900/80 text-xs uppercase tracking-wider text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-3.5 px-4">Contrat & Service</th>
                    <th className="py-3.5 px-4">Client</th>
                    <th className="py-3.5 px-4">Satellite</th>
                    <th className="py-3.5 px-4">Tarif & Cycle</th>
                    <th className="py-3.5 px-4">Prochaine Échéance</th>
                    <th className="py-3.5 px-4">Statut</th>
                    <th className="py-3.5 px-4 text-right">Actions & Gestion</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 text-slate-300">
                  {filteredContracts.map((contract) => (
                    <tr key={contract.id} className="hover:bg-slate-900/40 transition">
                      <td className="py-4 px-4">
                        <div className="font-bold text-white text-sm">{contract.serviceName}</div>
                        <div className="text-xs text-slate-500 font-mono">{contract.contractNumber}</div>
                      </td>

                      <td className="py-4 px-4">
                        <div className="font-semibold text-slate-200">{contract.clientName}</div>
                        <div className="text-xs text-slate-400">{contract.clientEmail}</div>
                        {contract.clientPhone && (
                          <div className="text-xs text-emerald-400 font-mono mt-0.5">
                            {contract.clientPhone}
                          </div>
                        )}
                      </td>

                      <td className="py-4 px-4">
                        <span className="inline-block text-xs font-mono font-bold px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-blue-400">
                          {contract.sourceSite}
                        </span>
                      </td>

                      <td className="py-4 px-4">
                        <div className="font-bold text-white">
                          {contract.amount.toFixed(2)} {contract.currency}
                        </div>
                        <div className="text-xs text-slate-500">
                          {contract.billingCycle === "MONTHLY"
                            ? "Mensuel"
                            : contract.billingCycle === "YEARLY"
                            ? "Annuel"
                            : contract.billingCycle}
                        </div>
                      </td>

                      <td className="py-4 px-4 font-mono text-xs">
                        <div className="text-white font-semibold">
                          {new Intl.DateTimeFormat("fr-FR", {
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                          }).format(new Date(contract.nextDueDate))}
                        </div>
                        <div className="text-[10px] text-slate-500 mt-0.5">
                          Rappel J-{contract.reminderDaysBefore || emailConfig?.defaultReminderDaysBefore || 5} • Grâce {contract.gracePeriodDays}j
                        </div>
                      </td>

                      <td className="py-4 px-4">{getStatusBadge(contract.status)}</td>

                      <td className="py-4 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {/* Communication Button (WhatsApp / Email / Link) */}
                          <button
                            onClick={() => openCommModal(contract)}
                            className="px-2.5 py-1.5 rounded-lg font-semibold text-xs text-emerald-300 bg-emerald-950/80 hover:bg-emerald-900 border border-emerald-700/60 transition flex items-center gap-1.5 shadow"
                            title="Ouvrir les options de communication client (Début de service, Rappel, Email, WhatsApp)"
                          >
                            <Share2 className="w-3.5 h-3.5 text-emerald-400" />
                            <span>Contacter</span>
                          </button>

                          {/* 1-Click Cash / Direct Settlement */}
                          {contract.latestUnpaidInvoice && (
                            <button
                              onClick={() =>
                                handleMarkPaid(
                                  contract.latestUnpaidInvoice!.id,
                                  contract.clientName,
                                  contract.latestUnpaidInvoice!.amount,
                                  contract.latestUnpaidInvoice!.currency,
                                  contract
                                )
                              }
                              className="px-2.5 py-1.5 rounded-lg font-semibold text-xs text-amber-300 bg-amber-950/80 hover:bg-amber-900 border border-amber-700/60 transition flex items-center gap-1.5 shadow"
                              title="Encaisser en cash / virement direct et renouveler l'échéance"
                            >
                              <DollarSign className="w-3.5 h-3.5 text-amber-400" />
                              <span>Encaisser</span>
                            </button>
                          )}

                          {/* Quick Copy Link */}
                          {contract.latestUnpaidInvoice?.paymentUrl && (
                            <button
                              onClick={() =>
                                copyToClipboard(
                                  contract.latestUnpaidInvoice!.paymentUrl,
                                  contract.id
                                )
                              }
                              className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-white transition"
                              title="Copier le lien direct de paiement"
                            >
                              {copiedId === contract.id ? (
                                <Check className="w-3.5 h-3.5 text-emerald-400" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )}

                          {/* Edit Button */}
                          <button
                            onClick={() => openEditModal(contract)}
                            className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-blue-400 transition"
                            title="Modifier ce service / contrat"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>

                          {/* Delete Button */}
                          <button
                            onClick={() => setDeletingContract(contract)}
                            className="p-1.5 rounded-lg bg-slate-900 hover:bg-rose-950/60 border border-slate-800 hover:border-rose-800 text-slate-400 hover:text-rose-400 transition"
                            title="Supprimer ce service"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Invoices Tab Content */}
      {activeTab === "invoices" && (
        <div className="glass-panel rounded-2xl border border-slate-800 overflow-hidden shadow-xl">
          {invoices.length === 0 ? (
            <div className="p-12 text-center text-slate-400">Aucune facture enregistrée</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-900/80 text-xs uppercase tracking-wider text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-3.5 px-4">Facture N°</th>
                    <th className="py-3.5 px-4">Service & Satellite</th>
                    <th className="py-3.5 px-4">Client</th>
                    <th className="py-3.5 px-4">Montant</th>
                    <th className="py-3.5 px-4">Échéance</th>
                    <th className="py-3.5 px-4">Statut</th>
                    <th className="py-3.5 px-4 text-right">Lien & Relance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 text-slate-300">
                  {invoices.map((inv) => (
                    <tr key={inv.id} className="hover:bg-slate-900/40 transition">
                      <td className="py-4 px-4 font-mono font-bold text-white text-xs">
                        {inv.invoiceNumber}
                      </td>

                      <td className="py-4 px-4">
                        <div className="font-semibold text-slate-200">{inv.serviceName}</div>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-400">
                          {inv.sourceSite}
                        </span>
                      </td>

                      <td className="py-4 px-4">
                        <div className="text-white text-xs font-semibold">{inv.clientName}</div>
                        <div className="text-[11px] text-slate-400">{inv.clientEmail}</div>
                        {inv.clientPhone && (
                          <div className="text-[11px] text-emerald-400 font-mono">
                            {inv.clientPhone}
                          </div>
                        )}
                      </td>

                      <td className="py-4 px-4 font-bold text-white">
                        {inv.amount.toFixed(2)} {inv.currency}
                      </td>

                      <td className="py-4 px-4 font-mono text-xs">
                        {new Intl.DateTimeFormat("fr-FR", {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        }).format(new Date(inv.dueDate))}
                      </td>

                      <td className="py-4 px-4">{getStatusBadge(inv.status)}</td>

                      <td className="py-4 px-4 text-right">
                        <div className="flex items-center justify-end gap-2">
                          {inv.status !== "PAID" && (
                            <button
                              onClick={() =>
                                handleMarkPaid(
                                  inv.id,
                                  inv.clientName,
                                  inv.amount,
                                  inv.currency
                                )
                              }
                              className="px-2.5 py-1 rounded-lg text-xs font-semibold text-amber-300 bg-amber-950/80 hover:bg-amber-900 border border-amber-700/60 transition flex items-center gap-1 shadow"
                              title="Encaisser en cash / règlement direct"
                            >
                              <DollarSign className="w-3.5 h-3.5 text-amber-400" />
                              <span>Encaisser</span>
                            </button>
                          )}

                          {inv.status === "PAID" && (
                            <button
                              onClick={() => {
                                const parentContract =
                                  contracts.find((c) => c.id === (inv as any).contractId) || {
                                    id: (inv as any).contractId || inv.id,
                                    contractNumber: "CTR-AUTO",
                                    serviceName: inv.serviceName,
                                    sourceSite: inv.sourceSite,
                                    clientName: inv.clientName,
                                    clientEmail: inv.clientEmail,
                                    clientPhone: inv.clientPhone,
                                    amount: inv.amount,
                                    currency: inv.currency,
                                    billingCycle: "MONTHLY",
                                    nextDueDate: inv.dueDate,
                                    status: "ACTIVE" as any,
                                    gracePeriodDays: 3,
                                  };
                                openCommModal(parentContract, inv, "paymentConfirmation");
                              }}
                              className="px-2.5 py-1 rounded-lg text-xs font-semibold text-emerald-300 bg-emerald-950/80 hover:bg-emerald-900 border border-emerald-700/60 transition flex items-center gap-1 shadow"
                              title="Ouvrir le reçu de confirmation de paiement (Email / WhatsApp)"
                            >
                              <Share2 className="w-3.5 h-3.5 text-emerald-400" />
                              <span>Reçu</span>
                            </button>
                          )}

                          {inv.status === "UNPAID" && inv.whatsappUrl && (
                            <a
                              href={inv.whatsappUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="px-2.5 py-1 rounded-lg text-xs font-semibold text-emerald-300 bg-emerald-950/80 hover:bg-emerald-900 border border-emerald-700/60 transition flex items-center gap-1 shadow"
                              title="WhatsApp Click-to-Chat direct"
                            >
                              <MessageCircle className="w-3.5 h-3.5 text-emerald-400" />
                              <span>WhatsApp</span>
                            </a>
                          )}

                          <a
                            href={inv.paymentUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-white transition"
                            title="Ouvrir la page de paiement"
                          >
                            <ExternalLink className="w-3.5 h-3.5 text-blue-400" />
                          </a>

                          <button
                            onClick={() => copyToClipboard(inv.paymentUrl, inv.id)}
                            className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-white transition"
                            title="Copier le lien de paiement"
                          >
                            {copiedId === inv.id ? (
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Currency & Exchange Rate Management Tab */}
      {activeTab === "currency" && (
        <div className="space-y-6 animate-in fade-in duration-200">
          {/* Header Banner */}
          <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-slate-800 space-y-3 bg-gradient-to-r from-slate-900/90 via-slate-900/60 to-amber-950/20">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="text-xl">💱</span>
                  <h2 className="text-xl font-bold text-white">
                    Console de Gestion du Taux de Change (USD ↔ HTG)
                  </h2>
                </div>
                <p className="text-xs sm:text-sm text-slate-400">
                  Contrôlez en direct le cours de conversion des Gourdes haïtiennes pour l’ensemble des factures récurrentes BWT, dons et paiements MonCash.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <Link
                  href="/terms"
                  target="_blank"
                  className="px-3 py-1.5 rounded-xl text-xs font-semibold text-slate-400 hover:text-amber-400 bg-slate-900 hover:bg-slate-800 border border-slate-800 transition flex items-center gap-1.5"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Politique de Change</span>
                </Link>
                <button
                  onClick={fetchCurrencyData}
                  disabled={currencyLoading}
                  className="px-3.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs font-semibold text-slate-300 hover:text-white transition flex items-center gap-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${currencyLoading ? "animate-spin text-amber-400" : ""}`} />
                  <span>Actualiser</span>
                </button>
              </div>
            </div>

            {/* Notification message feedback */}
            {currencySuccess && (
              <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-2 animate-in fade-in">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                <span>{currencySuccess}</span>
              </div>
            )}
            {currencyError && (
              <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2 animate-in fade-in">
                <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
                <span>{currencyError}</span>
              </div>
            )}
          </div>

          {/* 4 Interactive Rate Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            
            {/* Card 1 : Live Market Rate */}
            <div className="glass-panel p-5 rounded-2xl border border-slate-800 space-y-2 flex flex-col justify-between">
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                    Cours Officiel API
                  </span>
                  <span className="flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                    En direct
                  </span>
                </div>
                <div className="text-2xl font-black text-white">
                  {currencyData?.liveRate ? `${currencyData.liveRate.toFixed(2)} HTG` : "131.25 HTG"}
                </div>
                <div className="text-[11px] text-slate-500">
                  Taux brut interbancaire de base (1 USD).
                </div>
              </div>
              <div className="pt-2 border-t border-slate-800/80 text-[11px] text-slate-400">
                Source : Marché international & BRH
              </div>
            </div>

            {/* Card 2 : Safety Margin */}
            <div className="glass-panel p-5 rounded-2xl border border-slate-800 space-y-3 flex flex-col justify-between">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-amber-400 uppercase tracking-wider flex items-center gap-1">
                    <Percent className="w-3.5 h-3.5" /> Marge de Sécurité
                  </span>
                  <span className="text-xs font-bold text-amber-300">
                    +{currencyForm.marginPercent}%
                  </span>
                </div>

                <div className="space-y-1">
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    max="30"
                    value={currencyForm.marginPercent}
                    onChange={(e) =>
                      setCurrencyForm({ ...currencyForm, marginPercent: e.target.value })
                    }
                    disabled={currencyForm.manualOverride}
                    className="w-full px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-amber-500 disabled:opacity-50"
                  />
                  <div className="flex items-center gap-1 pt-1">
                    {["3.0", "5.0", "7.5", "10.0"].map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setCurrencyForm({ ...currencyForm, marginPercent: m })}
                        disabled={currencyForm.manualOverride}
                        className={`flex-1 py-1 text-[10px] font-semibold rounded-lg border transition ${
                          currencyForm.marginPercent === m
                            ? "bg-amber-500/20 border-amber-500/40 text-amber-300"
                            : "bg-slate-900/60 border-slate-800 text-slate-400 hover:text-white"
                        } disabled:opacity-40`}
                      >
                        +{m}%
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="text-[11px] text-slate-500 leading-tight">
                Absorbe la commission de 5% de Bazik lors du retrait MonCash.
              </div>
            </div>

            {/* Card 3 : Manual Override */}
            <div className={`glass-panel p-5 rounded-2xl border transition flex flex-col justify-between ${
              currencyForm.manualOverride
                ? "border-amber-500/50 bg-amber-950/20"
                : "border-slate-800"
            }`}>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider flex items-center gap-1">
                    <Sliders className="w-3.5 h-3.5 text-amber-400" /> Taux Forcé (Fixe)
                  </span>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      checked={currencyForm.manualOverride}
                      onChange={(e) =>
                        setCurrencyForm({ ...currencyForm, manualOverride: e.target.checked })
                      }
                      className="sr-only peer"
                    />
                    <div className="w-9 h-5 bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-amber-500"></div>
                  </label>
                </div>

                <div className="space-y-1">
                  <div className="relative">
                    <input
                      type="number"
                      step="0.5"
                      min="50"
                      max="400"
                      value={currencyForm.manualRate}
                      onChange={(e) =>
                        setCurrencyForm({ ...currencyForm, manualRate: e.target.value })
                      }
                      disabled={!currencyForm.manualOverride}
                      className={`w-full px-3 py-1.5 rounded-xl border text-sm font-semibold transition ${
                        currencyForm.manualOverride
                          ? "bg-slate-900 border-amber-500 text-amber-300 focus:outline-none"
                          : "bg-slate-900/50 border-slate-800 text-slate-500 cursor-not-allowed"
                      }`}
                    />
                    <span className="absolute right-3 top-2 text-xs text-slate-500 font-bold">
                      HTG
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {currencyForm.manualOverride
                      ? "⚠️ Le cours API est ignoré au profit de ce taux fixe."
                      : "Désactivé (Le cours API + marge est utilisé)."}
                  </div>
                </div>
              </div>

              <div className="pt-2 border-t border-slate-800/80 text-[11px] text-slate-400">
                Utile en cas de forte volatilité à Port-au-Prince.
              </div>
            </div>

            {/* Card 4 : Effective Applied Rate */}
            <div className="glass-panel p-5 rounded-2xl border border-amber-500/30 bg-gradient-to-br from-amber-500/10 to-amber-950/30 flex flex-col justify-between shadow-lg shadow-amber-950/20">
              <div className="space-y-1">
                <div className="text-xs font-bold text-amber-400 uppercase tracking-wider">
                  Taux Facturé au Client
                </div>
                <div className="text-3xl font-black text-amber-300 tracking-tight">
                  {currencyForm.manualOverride
                    ? `${Number(parseFloat(currencyForm.manualRate) || 135).toFixed(2)} HTG`
                    : `${(
                        (currencyData?.liveRate || 131.25) *
                        (1 + (parseFloat(currencyForm.marginPercent) || 0) / 100)
                      ).toFixed(2)} HTG`}
                </div>
                <div className="text-[11px] text-amber-200/70">
                  Pour 1.00 USD demandé sur MonCash
                </div>
              </div>

              <div className="pt-3 border-t border-amber-500/20 text-[11px] text-slate-400 space-y-0.5">
                <div>Dernière màj : {currencyData?.config?.updatedAt ? new Date(currencyData.config.updatedAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : "Récemment"}</div>
                <div className="text-[10px] text-slate-500">Par {currencyData?.config?.updatedBy || "Admin BWT"}</div>
              </div>
            </div>

          </div>

          {/* Simulated Conversion Sandbox Table */}
          <div className="glass-panel p-6 rounded-3xl border border-slate-800 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-amber-400" />
                  <span>Simulateur d’Encaissement Direct (MonCash)</span>
                </h3>
                <p className="text-xs text-slate-400">
                  Aperçu des montants réels qui seront demandés aux clients pour vos forfaits BWT :
                </p>
              </div>
              <span className="text-xs font-semibold text-slate-400">
                1 USD ={" "}
                <strong className="text-amber-400 font-bold">
                  {currencyForm.manualOverride
                    ? Number(parseFloat(currencyForm.manualRate) || 135).toFixed(2)
                    : (
                        (currencyData?.liveRate || 131.25) *
                        (1 + (parseFloat(currencyForm.marginPercent) || 0) / 100)
                      ).toFixed(2)}{" "}
                  HTG
                </strong>
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
              {[
                { usd: 10, label: "Forfait Essentiel" },
                { usd: 15, label: "Hébergement Web BWT" },
                { usd: 25, label: "Maintenance & Don VIP" },
                { usd: 100, label: "Contrat Annuel Pro" },
              ].map((item) => {
                const effRate = currencyForm.manualOverride
                  ? parseFloat(currencyForm.manualRate) || 135
                  : (currencyData?.liveRate || 131.25) * (1 + (parseFloat(currencyForm.marginPercent) || 0) / 100);
                const htgTotal = Math.round(item.usd * effRate);
                return (
                  <div key={item.usd} className="p-3.5 rounded-2xl bg-slate-900/80 border border-slate-800 space-y-1">
                    <div className="text-[11px] text-slate-400 font-medium">{item.label}</div>
                    <div className="text-xs text-slate-500 font-bold">${item.usd}.00 USD</div>
                    <div className="text-base font-extrabold text-amber-400">
                      {htgTotal.toLocaleString("fr-FR")} HTG
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Bottom Actions Bar */}
            <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-4 border-t border-slate-800">
              <button
                type="button"
                onClick={() => saveCurrencyConfig(true)}
                disabled={currencySaving}
                className="w-full sm:w-auto px-4 py-2.5 rounded-xl border border-slate-800 text-slate-400 hover:text-white hover:bg-slate-900 transition text-xs font-semibold disabled:opacity-50"
              >
                Réinitialiser en Mode Automatique (+5%)
              </button>

              <div className="flex items-center gap-3 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={() => saveCurrencyConfig(false)}
                  disabled={currencySaving}
                  className="w-full sm:w-auto px-6 py-2.5 rounded-xl font-bold text-white bg-amber-600 hover:bg-amber-700 transition shadow-lg shadow-amber-500/20 disabled:opacity-50 text-sm flex items-center justify-center gap-2"
                >
                  {currencySaving ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                      <span>Enregistrement en cours...</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-4 h-4" />
                      <span>Enregistrer les Paramètres de Change</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Automatic Emails & Dual-SMTP Failover Configuration Tab */}
      {activeTab === "emails" && (
        <div className="space-y-6 animate-in fade-in duration-200">
          {/* Header & Live Scheduler Status */}
          <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-slate-800 space-y-4 bg-gradient-to-r from-slate-900/90 via-slate-900/60 to-emerald-950/20">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2.5">
                  <Mail className="w-6 h-6 text-emerald-400" />
                  <h2 className="text-xl font-bold text-white">
                    Moteur d&apos;Emails Automatiques & Bascule SMTP (Failover)
                  </h2>
                </div>
                <p className="text-xs sm:text-sm text-slate-400">
                  Expédition automatique via <strong>mail.bittonik.com</strong> en priorité avec bascule instantanée sur <strong>Gmail (App Password)</strong> en cas d&apos;indisponibilité. Le planificateur intégré vérifie vos échéances 24h/24 toutes les 30 minutes.
                </p>
              </div>

              <button
                type="button"
                onClick={handleRunCronCheckNow}
                disabled={runningCronNow}
                className="px-4 py-2.5 rounded-xl font-bold text-xs text-white bg-emerald-600 hover:bg-emerald-700 transition shadow-lg shadow-emerald-500/20 flex items-center gap-2 shrink-0 disabled:opacity-50"
              >
                <RefreshCw className={`w-4 h-4 ${runningCronNow ? "animate-spin" : ""}`} />
                <span>{runningCronNow ? "Analyse en cours..." : "⚡ Vérifier les échéances maintenant"}</span>
              </button>
            </div>

            {schedulerState?.lastRunAt && (
              <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800 text-xs text-slate-300 flex flex-wrap items-center justify-between gap-2">
                <span>
                  Dernière vérification automatique :{" "}
                  <strong className="text-emerald-400">
                    {new Date(schedulerState.lastRunAt).toLocaleString("fr-FR")}
                  </strong>
                </span>
                {schedulerState.summary && (
                  <span className="text-slate-400 font-mono text-[11px]">
                    Contrats: {schedulerState.summary.checkedContracts ?? 0} | Préavis J-X:{" "}
                    {schedulerState.summary.renewalEmailsSent ?? 0} | Grâce:{" "}
                    {schedulerState.summary.graceEmailsSent ?? 0} | Suspensions:{" "}
                    {schedulerState.summary.suspensionEmailsSent ?? 0}
                  </span>
                )}
              </div>
            )}

            {emailFeedback && (
              <div
                className={`p-3.5 rounded-xl border text-xs flex items-center gap-2 ${
                  emailFeedback.type === "success"
                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                    : "bg-rose-500/10 border-rose-500/30 text-rose-300"
                }`}
              >
                {emailFeedback.type === "success" ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
                )}
                <span>{emailFeedback.text}</span>
              </div>
            )}
          </div>

          <form onSubmit={saveEmailSettings} className="space-y-6">
            {/* Anti-Spam Routing Strategy & DNS Deliverability Card */}
            <div className="glass-panel p-6 rounded-3xl border border-emerald-500/30 bg-emerald-950/10 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-400" />
                    <span>Stratégie Anti-Spam Gmail &amp; Alignement DMARC</span>
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Votre domaine possède une politique stricte <code>DMARC p=quarantine</code> et <code>DKIM t=s</code>. Choisissez le routage optimal pour arriver en Boîte Principale Gmail :
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleRunDnsDiagnosis}
                  disabled={dnsDiagnosing}
                  className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-emerald-300 transition shrink-0"
                >
                  {dnsDiagnosing ? "Audit DNS..." : "🔍 Vérifier SPF / DKIM / DMARC"}
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <label
                  onClick={() => setEmailConfig({ ...emailConfig, routingMode: "SMART_GMAIL" })}
                  className={`p-3.5 rounded-2xl border cursor-pointer transition space-y-1 ${
                    emailConfig.routingMode === "SMART_GMAIL"
                      ? "border-emerald-500 bg-emerald-950/40 text-white"
                      : "border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700"
                  }`}
                >
                  <div className="font-bold text-emerald-300 flex items-center justify-between">
                    <span>★ Routage Intelligent (Recommandé)</span>
                    <input
                      type="radio"
                      name="routingMode"
                      checked={emailConfig.routingMode === "SMART_GMAIL"}
                      onChange={() => setEmailConfig({ ...emailConfig, routingMode: "SMART_GMAIL" })}
                    />
                  </div>
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    Utilise <strong>Gmail SMTP</strong> vers les clients <code>@gmail.com</code> (zéro spam IP VPS, Reply-To vers BitTonik) et <strong>mail.bittonik.com</strong> vers tous les autres domaines.
                  </p>
                </label>

                <label
                  onClick={() => setEmailConfig({ ...emailConfig, routingMode: "PRIMARY_FIRST" })}
                  className={`p-3.5 rounded-2xl border cursor-pointer transition space-y-1 ${
                    (emailConfig.routingMode || "PRIMARY_FIRST") === "PRIMARY_FIRST"
                      ? "border-blue-500 bg-blue-950/40 text-white"
                      : "border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700"
                  }`}
                >
                  <div className="font-bold text-blue-300 flex items-center justify-between">
                    <span>mail.bittonik.com Prioritaire</span>
                    <input
                      type="radio"
                      name="routingMode"
                      checked={(emailConfig.routingMode || "PRIMARY_FIRST") === "PRIMARY_FIRST"}
                      onChange={() => setEmailConfig({ ...emailConfig, routingMode: "PRIMARY_FIRST" })}
                    />
                  </div>
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    Envoie tout via <strong>mail.bittonik.com</strong> (aligné DMARC/DKIM) et bascule sur Gmail uniquement en cas de panne technique.
                  </p>
                </label>

                <label
                  onClick={() => setEmailConfig({ ...emailConfig, routingMode: "GMAIL_FIRST" })}
                  className={`p-3.5 rounded-2xl border cursor-pointer transition space-y-1 ${
                    emailConfig.routingMode === "GMAIL_FIRST"
                      ? "border-amber-500 bg-amber-950/40 text-white"
                      : "border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700"
                  }`}
                >
                  <div className="font-bold text-amber-300 flex items-center justify-between">
                    <span>Gmail SMTP Prioritaire (100%)</span>
                    <input
                      type="radio"
                      name="routingMode"
                      checked={emailConfig.routingMode === "GMAIL_FIRST"}
                      onChange={() => setEmailConfig({ ...emailConfig, routingMode: "GMAIL_FIRST" })}
                    />
                  </div>
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    Envoie tous les emails via l&apos;infrastructure Google (<code>smtp.gmail.com</code>) avec <code>mail.bittonik.com</code> en secours.
                  </p>
                </label>
              </div>

              {emailConfig?.alignedPrimaryFrom && (
                <div className="text-[11px] text-slate-400">
                  Expéditeur aligné DMARC effectif sur mail.bittonik.com :{" "}
                  <code className="text-emerald-300 font-semibold">{emailConfig.alignedPrimaryFrom}</code>
                </div>
              )}

              {dnsAuditResult?.audit && (
                <div className="p-3.5 rounded-2xl bg-slate-950/80 border border-slate-800 text-xs grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <span className="text-slate-400 block text-[11px]">SPF ({dnsAuditResult.audit.domain})</span>
                    <span className={dnsAuditResult.audit.spf ? "text-emerald-400 font-mono font-semibold" : "text-rose-400"}>
                      {dnsAuditResult.audit.spf || "Manquant"}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">DKIM</span>
                    <span className={dnsAuditResult.audit.dkimFound ? "text-emerald-400 font-mono font-semibold" : "text-rose-400"}>
                      {dnsAuditResult.audit.dkimFound ? `Actif (${dnsAuditResult.audit.dkimSelector})` : "Non détecté"}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">DMARC</span>
                    <span className={dnsAuditResult.audit.dmarc ? "text-amber-300 font-mono font-semibold" : "text-rose-400"}>
                      {dnsAuditResult.audit.dmarc || "Manquant"}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">Reverse DNS (PTR)</span>
                    <span className={dnsAuditResult.audit.ptrHost ? "text-emerald-400 font-mono font-semibold" : "text-rose-400"}>
                      {dnsAuditResult.audit.ptrHost ? `${dnsAuditResult.audit.ptrHost} (${dnsAuditResult.audit.mxIp})` : "Manquant"}
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Card 1: Primary SMTP (mail.bittonik.com) */}
              <div className="glass-panel p-6 rounded-3xl border border-slate-800 space-y-4">
                <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                  <div>
                    <h3 className="text-sm font-bold text-white">
                      1. Serveur SMTP Principal (mail.bittonik.com)
                    </h3>
                    <p className="text-[11px] text-slate-400">
                      Utilisé en priorité pour tous les envois officiels
                    </p>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(emailConfig.primaryEnabled)}
                      onChange={(e) =>
                        setEmailConfig({ ...emailConfig, primaryEnabled: e.target.checked })
                      }
                      className="rounded border-slate-700 bg-slate-900 text-blue-600"
                    />
                    <span>Activer</span>
                  </label>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div className="col-span-2">
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Hôte SMTP
                    </label>
                    <input
                      type="text"
                      value={emailConfig.primaryHost || ""}
                      onChange={(e) =>
                        setEmailConfig({ ...emailConfig, primaryHost: e.target.value })
                      }
                      placeholder="mail.bittonik.com"
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Port (465 / 587)
                    </label>
                    <input
                      type="number"
                      value={emailConfig.primaryPort || 587}
                      onChange={(e) => {
                        const p = parseInt(e.target.value, 10) || 587;
                        setEmailConfig({
                          ...emailConfig,
                          primaryPort: p,
                          primarySecure: p === 465,
                        });
                      }}
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Utilisateur SMTP
                    </label>
                    <input
                      type="text"
                      value={emailConfig.primaryUser || ""}
                      onChange={(e) =>
                        setEmailConfig({ ...emailConfig, primaryUser: e.target.value })
                      }
                      placeholder="billing@bittonik.com"
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Mot de passe SMTP
                    </label>
                    <input
                      type="password"
                      value={emailConfig.primaryPass || ""}
                      onChange={(e) =>
                        setEmailConfig({ ...emailConfig, primaryPass: e.target.value })
                      }
                      placeholder="Mot de passe du compte mail"
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-800/60">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Nom affiché de l&apos;expéditeur
                    </label>
                    <input
                      type="text"
                      value={emailConfig.fromName || ""}
                      onChange={(e) =>
                        setEmailConfig({ ...emailConfig, fromName: e.target.value })
                      }
                      placeholder="BitTonik Pay-Hub / BWT"
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Email Expéditeur (From / Reply-To)
                    </label>
                    <input
                      type="email"
                      value={emailConfig.fromEmail || ""}
                      onChange={(e) =>
                        setEmailConfig({ ...emailConfig, fromEmail: e.target.value })
                      }
                      placeholder="billing@bittonik.com"
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>
              </div>

              {/* Card 2: Gmail App Password Fallback */}
              <div className="glass-panel p-6 rounded-3xl border border-slate-800 space-y-4 flex flex-col justify-between">
                <div className="space-y-4">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                    <div>
                      <h3 className="text-sm font-bold text-white">
                        2. Serveur de Secours Automatique (Gmail Fallback)
                      </h3>
                      <p className="text-[11px] text-slate-400">
                        Prend immédiatement le relais si mail.bittonik.com est injoignable
                      </p>
                    </div>
                    <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(emailConfig.gmailEnabled)}
                        onChange={(e) =>
                          setEmailConfig({ ...emailConfig, gmailEnabled: e.target.checked })
                        }
                        className="rounded border-slate-700 bg-slate-900 text-emerald-600"
                      />
                      <span>Activer</span>
                    </label>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Adresse Gmail
                    </label>
                    <input
                      type="email"
                      value={emailConfig.gmailUser || ""}
                      onChange={(e) =>
                        setEmailConfig({ ...emailConfig, gmailUser: e.target.value })
                      }
                      placeholder="votre.adresse@gmail.com"
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Mot de passe d&apos;application Gmail (16 caractères)
                    </label>
                    <input
                      type="password"
                      value={emailConfig.gmailAppPassword || ""}
                      onChange={(e) =>
                        setEmailConfig({ ...emailConfig, gmailAppPassword: e.target.value })
                      }
                      placeholder="xxxx xxxx xxxx xxxx"
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-emerald-500"
                    />
                    <p className="text-[11px] text-slate-500 mt-1">
                      Les espaces du mot de passe d&apos;application Google sont nettoyés automatiquement.
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Copie cachée Admin (BCC optionnel pour suivre les envois)
                    </label>
                    <input
                      type="email"
                      value={emailConfig.bccAdminEmail || ""}
                      onChange={(e) =>
                        setEmailConfig({ ...emailConfig, bccAdminEmail: e.target.value })
                      }
                      placeholder="Optionnel : admin@bittonik.com"
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Card 3: Lifecycle Automation Rules */}
            <div className="glass-panel p-6 rounded-3xl border border-slate-800 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-3">
                <div>
                  <h3 className="text-sm font-bold text-white">
                    3. Règles d&apos;Automatisation du Cycle de Facturation
                  </h3>
                  <p className="text-xs text-slate-400">
                    Protection anti-doublon intégrée : un client ne reçoit jamais deux fois le même rappel pour une même échéance.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-slate-300 font-semibold">Préavis par défaut :</span>
                  <input
                    type="number"
                    min="1"
                    max="60"
                    value={emailConfig.defaultReminderDaysBefore ?? 5}
                    onChange={(e) =>
                      setEmailConfig({
                        ...emailConfig,
                        defaultReminderDaysBefore: parseInt(e.target.value, 10) || 5,
                      })
                    }
                    className="w-16 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white text-xs font-bold text-center"
                  />
                  <span className="text-xs text-slate-400">jours avant</span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                <label className="p-3.5 rounded-2xl bg-slate-900/70 border border-slate-800 flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(emailConfig.autoSendRenewalReminder)}
                    onChange={(e) =>
                      setEmailConfig({ ...emailConfig, autoSendRenewalReminder: e.target.checked })
                    }
                    className="mt-0.5"
                  />
                  <div>
                    <div className="font-bold text-white">Préavis avant échéance (J-X)</div>
                    <div className="text-slate-400 text-[11px]">
                      Envoie le rappel + lien 1-clic X jours avant la date limite (défaut: 5j)
                    </div>
                  </div>
                </label>

                <label className="p-3.5 rounded-2xl bg-slate-900/70 border border-slate-800 flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(emailConfig.autoSendGraceReminder)}
                    onChange={(e) =>
                      setEmailConfig({ ...emailConfig, autoSendGraceReminder: e.target.checked })
                    }
                    className="mt-0.5"
                  />
                  <div>
                    <div className="font-bold text-amber-300">Alerte Période de Grâce (Jour J)</div>
                    <div className="text-slate-400 text-[11px]">
                      Rappel urgent automatique dès que l&apos;échéance est dépassée
                    </div>
                  </div>
                </label>

                <label className="p-3.5 rounded-2xl bg-slate-900/70 border border-slate-800 flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(emailConfig.autoSendSuspensionNotice)}
                    onChange={(e) =>
                      setEmailConfig({ ...emailConfig, autoSendSuspensionNotice: e.target.checked })
                    }
                    className="mt-0.5"
                  />
                  <div>
                    <div className="font-bold text-rose-300">Avis de Suspension + Réactivation</div>
                    <div className="text-slate-400 text-[11px]">
                      Envoyé à l&apos;expiration des jours de grâce avec lien de réactivation
                    </div>
                  </div>
                </label>

                <label className="p-3.5 rounded-2xl bg-slate-900/70 border border-slate-800 flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(emailConfig.autoSendPaymentReceipt)}
                    onChange={(e) =>
                      setEmailConfig({ ...emailConfig, autoSendPaymentReceipt: e.target.checked })
                    }
                    className="mt-0.5"
                  />
                  <div>
                    <div className="font-bold text-emerald-300">Reçu Officiel dès Paiement</div>
                    <div className="text-slate-400 text-[11px]">
                      Envoyé automatiquement après paiement MonCash/Stripe/PayPal ou Encaisser
                    </div>
                  </div>
                </label>

                <label className="p-3.5 rounded-2xl bg-slate-900/70 border border-slate-800 flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(emailConfig.autoSendServiceStart)}
                    onChange={(e) =>
                      setEmailConfig({ ...emailConfig, autoSendServiceStart: e.target.checked })
                    }
                    className="mt-0.5"
                  />
                  <div>
                    <div className="font-bold text-blue-300">Activation Nouveau Contrat</div>
                    <div className="text-slate-400 text-[11px]">
                      Envoie la facture initiale à la création d&apos;un service
                    </div>
                  </div>
                </label>
              </div>

              <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-4 border-t border-slate-800">
                <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                  <input
                    type="email"
                    value={testEmailTarget}
                    onChange={(e) => setTestEmailTarget(e.target.value)}
                    placeholder="Email pour tester (ex: vous@gmail.com)"
                    className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-white text-xs w-60 focus:outline-none focus:border-emerald-500"
                  />
                  <button
                    type="button"
                    disabled={emailTesting}
                    onClick={() => handleSendTestEmail("AUTO")}
                    className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-emerald-700/50 text-xs font-semibold transition disabled:opacity-50"
                  >
                    {emailTesting ? "Test en cours..." : "Tester Auto"}
                  </button>
                  <button
                    type="button"
                    disabled={emailTesting}
                    onClick={() => handleSendTestEmail("PRIMARY")}
                    className="px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 text-xs transition disabled:opacity-50"
                  >
                    Tester Principal
                  </button>
                  <button
                    type="button"
                    disabled={emailTesting}
                    onClick={() => handleSendTestEmail("GMAIL")}
                    className="px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 text-xs transition disabled:opacity-50"
                  >
                    Tester Gmail
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={emailSaving}
                  className="w-full sm:w-auto px-6 py-2.5 rounded-xl font-bold text-white bg-blue-600 hover:bg-blue-700 transition shadow-lg shadow-blue-500/20 text-sm flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <Check className="w-4 h-4" />
                  <span>{emailSaving ? "Enregistrement..." : "Enregistrer la Configuration Email"}</span>
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Communication Client (WhatsApp, Email, Copie de message) */}
      {commModalData && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-slate-800 max-w-2xl w-full space-y-6 shadow-2xl relative max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-800 pb-4">
              <div>
                <h3 className="text-lg font-bold text-white flex items-center gap-2">
                  <Share2 className="w-5 h-5 text-emerald-400" />
                  <span>Communication Client</span>
                </h3>
                <p className="text-xs text-slate-400">
                  {commModalData.contract.serviceName} • {commModalData.contract.clientName} (Facture {commModalData.invoice.invoiceNumber})
                </p>
              </div>
              <button
                onClick={() => setCommModalData(null)}
                className="text-slate-400 hover:text-white p-1 rounded-lg text-lg"
              >
                ✕
              </button>
            </div>

            {/* Type de message selector */}
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-300">
                Type de message à transmettre :
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <button
                  type="button"
                  onClick={() => setCommType("serviceStart")}
                  className={`p-3 rounded-xl border text-left transition ${
                    commType === "serviceStart"
                      ? "border-blue-500 bg-blue-950/40 text-white"
                      : "border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700"
                  }`}
                >
                  <div className="font-bold text-xs text-blue-400 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Début Service</span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">
                    Activation & facture initiale
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setCommType("renewalDue")}
                  className={`p-3 rounded-xl border text-left transition ${
                    commType === "renewalDue"
                      ? "border-emerald-500 bg-emerald-950/40 text-white"
                      : "border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700"
                  }`}
                >
                  <div className="font-bold text-xs text-emerald-400 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" />
                    <span>Rappel</span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">
                    Échéance à venir
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setCommType("gracePeriod")}
                  className={`p-3 rounded-xl border text-left transition ${
                    commType === "gracePeriod"
                      ? "border-amber-500 bg-amber-950/40 text-white"
                      : "border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700"
                  }`}
                >
                  <div className="font-bold text-xs text-amber-400 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>Grâce</span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">
                    Dernier rappel urgent
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setCommType("paymentConfirmation")}
                  className={`p-3 rounded-xl border text-left transition ${
                    commType === "paymentConfirmation"
                      ? "border-emerald-500 bg-emerald-950/40 text-white"
                      : "border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700"
                  }`}
                >
                  <div className="font-bold text-xs text-emerald-400 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Reçu Payé</span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">
                    Confirmation & renouvellement
                  </div>
                </button>
              </div>
            </div>

            {/* Canal de diffusion (WhatsApp vs Email) */}
            <div className="flex p-1 rounded-xl bg-slate-900 border border-slate-800">
              <button
                type="button"
                onClick={() => setCommChannel("whatsapp")}
                className={`flex-1 py-2 rounded-lg text-xs font-bold transition flex items-center justify-center gap-2 ${
                  commChannel === "whatsapp"
                    ? "bg-emerald-600 text-white shadow"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <MessageCircle className="w-3.5 h-3.5" />
                <span>WhatsApp (Option A)</span>
              </button>
              <button
                type="button"
                onClick={() => setCommChannel("email")}
                className={`flex-1 py-2 rounded-lg text-xs font-bold transition flex items-center justify-center gap-2 ${
                  commChannel === "email"
                    ? "bg-blue-600 text-white shadow"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <Mail className="w-3.5 h-3.5" />
                <span>Email Professionnel</span>
              </button>
            </div>

            {/* Message Preview Box */}
            {(() => {
              const notifs = commModalData.invoice.notifications;
              const activeNotif: NotificationBundle = notifs ? notifs[commType] : null;

              if (commChannel === "whatsapp") {
                return (
                  <div className="space-y-4">
                    <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 text-xs font-mono text-slate-300 whitespace-pre-wrap leading-relaxed max-h-60 overflow-y-auto">
                      {activeNotif?.whatsappText || "Génération du texte en cours..."}
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
                      <button
                        type="button"
                        onClick={() =>
                          copyToClipboard(
                            activeNotif?.whatsappText || "",
                            "modal-wa-text"
                          )
                        }
                        className="px-4 py-2.5 rounded-xl border border-slate-700 hover:bg-slate-800 text-slate-300 text-xs font-semibold flex items-center gap-2"
                      >
                        {copiedId === "modal-wa-text" ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                            <span>Copié !</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>Copier le texte</span>
                          </>
                        )}
                      </button>

                      {activeNotif?.whatsappUrl && (
                        <a
                          href={activeNotif.whatsappUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-5 py-2.5 rounded-xl font-bold text-white bg-emerald-600 hover:bg-emerald-700 transition shadow-lg shadow-emerald-500/20 text-xs flex items-center gap-2"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>Ouvrir WhatsApp</span>
                        </a>
                      )}
                    </div>
                  </div>
                );
              } else {
                return (
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <div className="text-[11px] font-semibold text-slate-400">Objet de l&apos;email :</div>
                      <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-xs text-white font-medium">
                        {activeNotif?.emailSubject || ""}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="text-[11px] font-semibold text-slate-400">Corps de l&apos;email :</div>
                      <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 text-xs font-mono text-slate-300 whitespace-pre-wrap leading-relaxed max-h-52 overflow-y-auto">
                        {activeNotif?.emailBody || ""}
                      </div>
                    </div>

                    {directEmailStatus && (
                      <div
                        className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
                          directEmailStatus.type === "success"
                            ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                            : "bg-rose-500/10 border-rose-500/30 text-rose-300"
                        }`}
                      >
                        {directEmailStatus.type === "success" ? (
                          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                        ) : (
                          <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
                        )}
                        <span>{directEmailStatus.text}</span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
                      <button
                        type="button"
                        onClick={() =>
                          copyToClipboard(
                            `Objet : ${activeNotif?.emailSubject}\n\n${activeNotif?.emailBody}`,
                            "modal-email-text"
                          )
                        }
                        className="px-4 py-2.5 rounded-xl border border-slate-700 hover:bg-slate-800 text-slate-300 text-xs font-semibold flex items-center gap-2"
                      >
                        {copiedId === "modal-email-text" ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                            <span>Email copié !</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>Copier</span>
                          </>
                        )}
                      </button>

                      {activeNotif?.mailtoUrl && (
                        <a
                          href={activeNotif.mailtoUrl}
                          className="px-4 py-2.5 rounded-xl border border-slate-700 hover:bg-slate-800 text-slate-300 text-xs font-semibold flex items-center gap-2"
                        >
                          <Mail className="w-3.5 h-3.5" />
                          <span>Messagerie locale</span>
                        </a>
                      )}

                      <button
                        type="button"
                        disabled={sendingDirectEmail}
                        onClick={() => handleSendDirectClientEmail(commModalData.invoice.id)}
                        className="px-5 py-2.5 rounded-xl font-bold text-white bg-blue-600 hover:bg-blue-700 transition shadow-lg shadow-blue-500/20 text-xs flex items-center gap-2 disabled:opacity-50"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>
                          {sendingDirectEmail
                            ? "Envoi SMTP..."
                            : "Envoyer via Pay-Hub"}
                        </span>
                      </button>
                    </div>
                  </div>
                );
              }
            })()}

            {/* Direct Link Section */}
            <div className="pt-4 border-t border-slate-800/80 flex items-center justify-between text-xs text-slate-400">
              <span className="truncate max-w-xs">{commModalData.invoice.paymentUrl}</span>
              <button
                type="button"
                onClick={() =>
                  copyToClipboard(commModalData.invoice.paymentUrl, "modal-link")
                }
                className="text-blue-400 hover:text-blue-300 font-semibold flex items-center gap-1 shrink-0"
              >
                {copiedId === "modal-link" ? "Lien copié !" : "Copier le lien direct"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Edit Service / Contract */}
      {editingContract && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-slate-800 max-w-lg w-full space-y-6 shadow-2xl relative max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-800 pb-4">
              <div>
                <h3 className="text-lg font-bold text-white">Modifier le Service</h3>
                <p className="text-xs text-slate-400">
                  {editingContract.contractNumber} • {editingContract.sourceSite}
                </p>
              </div>
              <button
                onClick={() => setEditingContract(null)}
                className="text-slate-400 hover:text-white p-1 rounded-lg"
              >
                ✕
              </button>
            </div>

            {editError && (
              <div className="p-3.5 rounded-xl bg-rose-950/80 border border-rose-800 text-rose-200 text-xs">
                {editError}
              </div>
            )}

            <form onSubmit={handleUpdateContract} className="space-y-4 text-sm">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Nom du Service
                </label>
                <input
                  type="text"
                  required
                  value={editFormData.serviceName}
                  onChange={(e) =>
                    setEditFormData({ ...editFormData, serviceName: e.target.value })
                  }
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Tarif Récurrent
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={editFormData.amount}
                    onChange={(e) =>
                      setEditFormData({ ...editFormData, amount: e.target.value })
                    }
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Devise</label>
                  <select
                    value={editFormData.currency}
                    onChange={(e) =>
                      setEditFormData({ ...editFormData, currency: e.target.value })
                    }
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                  >
                    <option value="USD">USD ($)</option>
                    <option value="HTG">HTG (Gourdes)</option>
                    <option value="EUR">EUR (€)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Cycle de Facturation
                  </label>
                  <select
                    value={editFormData.billingCycle}
                    onChange={(e) =>
                      setEditFormData({ ...editFormData, billingCycle: e.target.value })
                    }
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                  >
                    <option value="MONTHLY">Mensuel (1 mois)</option>
                    <option value="QUARTERLY">Trimestriel (3 mois)</option>
                    <option value="SEMIANNUAL">Semestriel (6 mois)</option>
                    <option value="YEARLY">Annuel (1 an)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Statut du Service
                  </label>
                  <select
                    value={editFormData.status}
                    onChange={(e) =>
                      setEditFormData({ ...editFormData, status: e.target.value })
                    }
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                  >
                    <option value="ACTIVE">Actif</option>
                    <option value="PENDING_RENEWAL">À renouveler</option>
                    <option value="GRACE_PERIOD">Période de grâce</option>
                    <option value="SUSPENDED">Suspendu</option>
                    <option value="CANCELLED">Annulé</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Prochaine Échéance
                  </label>
                  <input
                    type="date"
                    required
                    value={editFormData.nextDueDate}
                    onChange={(e) =>
                      setEditFormData({ ...editFormData, nextDueDate: e.target.value })
                    }
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-emerald-400 mb-1">
                    Rappel (Jours avant)
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="60"
                    value={editFormData.reminderDaysBefore}
                    onChange={(e) =>
                      setEditFormData({ ...editFormData, reminderDaysBefore: e.target.value })
                    }
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Jours de Grâce (après)
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={editFormData.gracePeriodDays}
                    onChange={(e) =>
                      setEditFormData({ ...editFormData, gracePeriodDays: e.target.value })
                    }
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              <div className="border-t border-slate-800/80 pt-3 space-y-3">
                <div className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                  Client Associé
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Nom du Client
                  </label>
                  <input
                    type="text"
                    required
                    value={editFormData.clientName}
                    onChange={(e) =>
                      setEditFormData({ ...editFormData, clientName: e.target.value })
                    }
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Email</label>
                    <input
                      type="email"
                      required
                      value={editFormData.clientEmail}
                      onChange={(e) =>
                        setEditFormData({ ...editFormData, clientEmail: e.target.value })
                      }
                      className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Téléphone
                    </label>
                    <input
                      type="tel"
                      value={editFormData.clientPhone}
                      onChange={(e) =>
                        setEditFormData({ ...editFormData, clientPhone: e.target.value })
                      }
                      className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditingContract(null)}
                  className="px-4 py-2.5 rounded-xl text-slate-400 hover:text-white hover:bg-slate-900 transition text-sm"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={updating}
                  className="px-5 py-2.5 rounded-xl font-bold text-white bg-blue-600 hover:bg-blue-700 transition shadow-lg shadow-blue-500/20 disabled:opacity-50 text-sm flex items-center gap-2"
                >
                  {updating ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                      <span>Enregistrement...</span>
                    </>
                  ) : (
                    <span>Sauvegarder les modifications</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Delete Confirmation */}
      {deletingContract && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-rose-900/50 max-w-md w-full space-y-5 shadow-2xl relative">
            <div className="w-12 h-12 rounded-2xl bg-rose-600/10 border border-rose-500/20 text-rose-400 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>

            <div className="text-center space-y-2">
              <h3 className="text-lg font-bold text-white">Supprimer ce Service ?</h3>
              <p className="text-xs text-slate-300 leading-relaxed">
                Êtes-vous sûr de vouloir supprimer définitivement le service{" "}
                <strong className="text-white">{deletingContract.serviceName}</strong> (Contrat{" "}
                <code className="text-blue-400">{deletingContract.contractNumber}</code>) ?
                <br />
                Les factures impayées rattachées seront également supprimées.
              </p>
            </div>

            <div className="flex items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => setDeletingContract(null)}
                className="px-4 py-2.5 rounded-xl text-slate-400 hover:text-white hover:bg-slate-900 transition text-xs font-semibold"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={handleDeleteContract}
                disabled={deleting}
                className="px-5 py-2.5 rounded-xl font-bold text-white bg-rose-600 hover:bg-rose-700 transition shadow-lg shadow-rose-600/20 text-xs flex items-center gap-2 disabled:opacity-50"
              >
                {deleting ? (
                  <>
                    <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                    <span>Suppression...</span>
                  </>
                ) : (
                  <span>Confirmer la suppression</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Create Recurring Contract */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-slate-800 max-w-lg w-full space-y-6 shadow-2xl relative max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-800 pb-4">
              <div>
                <h3 className="text-lg font-bold text-white">Nouveau Contrat de Service</h3>
                <p className="text-xs text-slate-400">
                  Création d&apos;un service récurrent (Hébergement BWT, PressTonik, etc.) avec facture initiale
                </p>
              </div>
              <button
                onClick={() => setShowCreateModal(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg"
              >
                ✕
              </button>
            </div>

            {formError && (
              <div className="p-3.5 rounded-xl bg-rose-950/80 border border-rose-800 text-rose-200 text-xs">
                {formError}
              </div>
            )}

            <form onSubmit={handleCreateContract} className="space-y-4 text-sm">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Nom du Service * (ex: Hébergement Web UCS, Maintenance Pro)
                </label>
                <input
                  type="text"
                  required
                  value={formData.serviceName}
                  onChange={(e) => setFormData({ ...formData, serviceName: e.target.value })}
                  placeholder="Ex: Hébergement Blessed Wing Technology"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white placeholder-slate-500 text-sm focus:outline-none focus:border-blue-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Satellite / Prestataire *
                  </label>
                  <select
                    value={formData.sourceSite}
                    onChange={(e) => setFormData({ ...formData, sourceSite: e.target.value })}
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                  >
                    <option value="BWT">Blessed Wing Technology (BWT)</option>
                    <option value="PRESSTONIK">PressTonik</option>
                    <option value="SHOPTONIK">ShopTonik</option>
                    <option value="ACADEMY">BitTonik Academy</option>
                    <option value="MEMOTONIK">MemoTonik</option>
                    <option value="CUSTOM">Autre Prestataire</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Cycle de Facturation *
                  </label>
                  <select
                    value={formData.billingCycle}
                    onChange={(e) => setFormData({ ...formData, billingCycle: e.target.value })}
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                  >
                    <option value="MONTHLY">Mensuel (1 mois)</option>
                    <option value="QUARTERLY">Trimestriel (3 mois)</option>
                    <option value="SEMIANNUAL">Semestriel (6 mois)</option>
                    <option value="YEARLY">Annuel (1 an)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Date de Début du Service
                  </label>
                  <input
                    type="date"
                    value={formData.startDate}
                    onChange={(e) => setFormData({ ...formData, startDate: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Date d&apos;Échéance 1ère Facture
                  </label>
                  <input
                    type="date"
                    value={formData.firstDueDate}
                    onChange={(e) => setFormData({ ...formData, firstDueDate: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Montant Récurrent *
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={formData.amount}
                    onChange={(e) => setFormData({ ...formData, amount: e.target.value })}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Devise *</label>
                  <select
                    value={formData.currency}
                    onChange={(e) => setFormData({ ...formData, currency: e.target.value })}
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                  >
                    <option value="USD">USD ($)</option>
                    <option value="HTG">HTG (Gourdes Haïti)</option>
                    <option value="EUR">EUR (€)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-emerald-400 mb-1">
                    Préavis Rappel Auto (Jours avant)
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="60"
                    value={formData.reminderDaysBefore}
                    onChange={(e) =>
                      setFormData({ ...formData, reminderDaysBefore: e.target.value })
                    }
                    className="w-full px-3.5 py-2 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Jours de Grâce (après échéance)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="30"
                    value={formData.gracePeriodDays}
                    onChange={(e) =>
                      setFormData({ ...formData, gracePeriodDays: e.target.value })
                    }
                    className="w-full px-3.5 py-2 rounded-xl bg-slate-900 border border-slate-800 text-white text-sm focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              <div className="border-t border-slate-800/80 pt-4 space-y-3">
                <div className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                  Informations du Client
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Nom Complet du Client *
                  </label>
                  <input
                    type="text"
                    required
                    value={formData.clientName}
                    onChange={(e) => setFormData({ ...formData, clientName: e.target.value })}
                    placeholder="Ex: Junior Pierre / Entreprise"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white placeholder-slate-500 text-sm focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Email *</label>
                    <input
                      type="email"
                      required
                      value={formData.clientEmail}
                      onChange={(e) => setFormData({ ...formData, clientEmail: e.target.value })}
                      placeholder="client@domaine.com"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white placeholder-slate-500 text-sm focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Téléphone (WhatsApp / MonCash)
                    </label>
                    <input
                      type="tel"
                      value={formData.clientPhone}
                      onChange={(e) => setFormData({ ...formData, clientPhone: e.target.value })}
                      placeholder="+509 3701 2345"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-white placeholder-slate-500 text-sm focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>
                <label className="flex items-center gap-2 pt-1 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formData.sendWelcomeEmail}
                    onChange={(e) =>
                      setFormData({ ...formData, sendWelcomeEmail: e.target.checked })
                    }
                    className="rounded border-slate-700 bg-slate-900 text-blue-600"
                  />
                  <span>
                    Envoyer immédiatement l&apos;email d&apos;activation &amp; la 1ère facture au client
                  </span>
                </label>
              </div>

              <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2.5 rounded-xl text-slate-400 hover:text-white hover:bg-slate-900 transition text-sm"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="px-5 py-2.5 rounded-xl font-bold text-white bg-blue-600 hover:bg-blue-700 transition shadow-lg shadow-blue-500/20 disabled:opacity-50 text-sm flex items-center gap-2"
                >
                  {creating ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                      <span>Enregistrement...</span>
                    </>
                  ) : (
                    <span>Créer le Contrat & la Facture</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Page Footer */}
      <footer className="pt-8 mt-12 border-t border-slate-800/80 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
        <div>
          © {new Date().getFullYear()} Blessed Wing Technology (BWT) • BitTonik Pay-Hub v2.0
        </div>
        <div className="flex items-center gap-4">
          <Link href="/terms" target="_blank" className="hover:text-amber-400 transition underline underline-offset-4">
            Conditions Générales & Politique de Change
          </Link>
          <Link href="/donate" className="hover:text-slate-300 transition">
            Faire un don
          </Link>
        </div>
      </footer>
    </div>
  );
}
