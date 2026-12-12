import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifySatelliteApiAuth } from "@/lib/auth";
import { POST as createPayoutHandler } from "@/app/api/payouts/create/route";

export { createPayoutHandler as POST };

/**
 * GET /api/v1/payouts?payout_id=...
 * Authenticated endpoint to query the status of a payout.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await verifySatelliteApiAuth(req);
    if (!auth.authorized) {
      return NextResponse.json({ success: false, error: "Non autorisé." }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const payoutId = searchParams.get("payout_id") || searchParams.get("payoutId");

    if (!payoutId) {
      return NextResponse.json(
        { success: false, error: "Paramètre 'payout_id' requis." },
        { status: 400 }
      );
    }

    const payout = await prisma.payout.findUnique({
      where: { id: payoutId },
    });

    if (!payout) {
      return NextResponse.json(
        { success: false, error: "Retrait introuvable." },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      payout: {
        payoutId: payout.id,
        sellerId: payout.sellerId,
        sourceSite: payout.sourceSite,
        amount: Number(payout.amount),
        currency: payout.currency,
        channel: payout.channel,
        destination: payout.destination,
        status: payout.status,
        providerPayoutId: payout.providerPayoutId,
        failureReason: payout.failureReason,
        metadata: payout.metadata,
        createdAt: payout.createdAt,
        updatedAt: payout.updatedAt,
      },
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || "Erreur serveur." },
      { status: 500 }
    );
  }
}
