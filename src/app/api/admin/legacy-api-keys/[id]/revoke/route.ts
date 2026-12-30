import { NextResponse } from "next/server";

import { requireAdminSession } from "@/lib/auth/admin";
import { revokeApiKey } from "@/lib/api/keys";
import { getDb, withTransaction } from "@/lib/db/connection";
import { logRouteError } from "@/lib/security/logging";
import {
  applyRateLimit,
  buildRateLimitKey,
} from "@/lib/security/route-controls";
import {
  getClientIpAddress,
  getRequestPathname,
  getRequestUserAgent,
} from "@/lib/security/request";
import { recordSystemAuditEvent } from "@/lib/services/system-audit";
import { isMissingSchemaError } from "@/lib/settings";

// Revokes one API key. Administrators only. The key stops working on the
// next request: authentication reads revoked_at every time.

type RevokeContext = {
  params: Promise<{
    id: string;
  }>;
};

const noStore = { "cache-control": "private, no-store" };

export async function POST(request: Request, context: RevokeContext) {
  const sessionResult = await requireAdminSession(request);

  if (sessionResult instanceof Response) {
    return sessionResult;
  }

  const session = sessionResult;
  const { id } = await context.params;
  const rateLimitResponse = await applyRateLimit({
    category: "api_key_revoke",
    key: buildRateLimitKey(["api-key-revoke", session.user.id]),
    limit: 30,
    request,
    userId: session.user.id,
    windowMs: 10 * 60 * 1000,
  });

  if (rateLimitResponse) {
    return rateLimitResponse;
  }

  try {
    const revoked = await withTransaction(async (tx) => {
      const key = await revokeApiKey(id, tx);

      if (!key) {
        return null;
      }

      await recordSystemAuditEvent(
        {
          actorEmail: session.user.email,
          actorUserId: session.user.id,
          event: "api_key_revoked",
          ipAddress: getClientIpAddress(request.headers),
          metadata: {
            keyId: key.id,
            keyLast4: key.keyLast4,
            keyPrefix: key.keyPrefix,
            name: key.name,
          },
          userAgent: getRequestUserAgent(request.headers),
        },
        tx,
      );

      return key;
    }, getDb());

    if (!revoked) {
      return NextResponse.json(
        {
          error: "That API key has already been revoked, or it does not exist.",
        },
        { headers: noStore, status: 404 },
      );
    }

    return NextResponse.json(
      { revoked: { id: revoked.id, revokedAt: revoked.revokedAt } },
      { headers: noStore },
    );
  } catch (error) {
    if (isMissingSchemaError(error)) {
      return NextResponse.json(
        {
          error:
            "API keys are not available until the database migration has been applied.",
        },
        { headers: noStore, status: 503 },
      );
    }

    logRouteError(error, {
      category: "api_key_failure",
      ipAddress: getClientIpAddress(request.headers),
      message: "Unexpected failure while revoking an API key.",
      path: getRequestPathname(request),
      userId: session.user.id,
    });

    return NextResponse.json(
      { error: "The API key could not be revoked." },
      { headers: noStore, status: 500 },
    );
  }
}
