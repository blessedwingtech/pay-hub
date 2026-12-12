import { NextRequest, NextResponse } from "next/server";
import { verifyCheckoutQuerySignature } from "@/lib/checkout-session";

/**
 * POST /api/v1/checkout/verify
 * Validates an HMAC-signed query-param checkout URL immediately when /checkout?...&sig=... loads.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const result = await verifyCheckoutQuerySignature({
      amount: body.amount,
      rawAmount: body.rawAmount,
      currency: body.currency || "USD",
      metadata: body.metadata,
      rawMetadata: body.rawMetadata,
      sourceSite: body.sourceSite || "BITTONIK",
      signature: body.signature || body.sig,
      timestamp: body.timestamp || body.ts,
    });

    if (!result.valid) {
      return NextResponse.json(
        { success: false, valid: false, error: result.reason },
        { status: 403 }
      );
    }

    return NextResponse.json({ success: true, valid: true });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, valid: false, error: err?.message || "Erreur de vérification" },
      { status: 400 }
    );
  }
}
