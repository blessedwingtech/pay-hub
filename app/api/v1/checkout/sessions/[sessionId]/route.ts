import { NextRequest, NextResponse } from "next/server";
import { getCheckoutSessionRecord } from "@/lib/checkout-session";
import { verifySatelliteApiAuth } from "@/lib/auth";
import { resolveSatelliteConfig } from "@/lib/types";

/**
 * GET /api/v1/checkout/sessions/[sessionId]
 * - Public browser call (from /checkout?session_id=...): returns safe display fields (no webhookUrl/internal secrets).
 * - Authenticated backend call (with Authorization: Bearer <SECRET>): returns full session state including metadata & transactionId.
 */
export async function GET(
  req: NextRequest,
  context: { params: { sessionId: string } }
) {
  try {
    const sessionId = context.params?.sessionId;
    if (!sessionId) {
      return NextResponse.json({ success: false, error: "sessionId manquant." }, { status: 400 });
    }

    const session = await getCheckoutSessionRecord(sessionId);
    if (!session) {
      return NextResponse.json(
        { success: false, error: "Session de paiement introuvable ou invalide." },
        { status: 404 }
      );
    }

    const branding = resolveSatelliteConfig({
      sourceSite: session.sourceSite,
      siteName: session.siteName,
      accentColor: session.accentColor,
      logoText: session.logoText,
      logoUrl: session.logoUrl,
    });

    const auth = await verifySatelliteApiAuth(req, session.sourceSite);

    return NextResponse.json({
      success: true,
      session: {
        id: session.id,
        sourceSite: session.sourceSite,
        amount: session.amount,
        currency: session.currency,
        type: session.type,
        planId: session.planId || null,
        description: session.description || `${branding.displayName} - Paiement`,
        email: session.email || "",
        fullName: session.fullName || "",
        cancelUrl: session.cancelUrl,
        returnUrl: session.returnUrl,
        allowedProviders: session.allowedProviders || ["STRIPE", "PAYPAL", "MONCASH"],
        status: session.status,
        expiresAt: session.expiresAt,
        branding: {
          displayName: branding.displayName,
          accentColor: branding.accentColor,
          logoText: branding.logoText,
          logoUrl: branding.logoUrl || null,
        },
        // Full server-to-server audit fields only when authenticated
        ...(auth.authorized
          ? {
              userId: session.userId,
              metadata: session.metadata,
              transactionId: session.transactionId,
              webhookUrl: session.webhookUrl,
              createdAt: session.createdAt,
            }
          : {}),
      },
    });
  } catch (error: any) {
    console.error("[API v1/checkout/sessions/[id] GET] Error:", error);
    return NextResponse.json(
      { success: false, error: "Erreur lors de la lecture de la session." },
      { status: 500 }
    );
  }
}
