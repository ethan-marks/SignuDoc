import { NextResponse } from "next/server";

import { requireAdminSession } from "@/lib/auth/admin";
import { createApiKey, listApiKeys, readApiKeyLabel } from "@/lib/api/keys";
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

// API keys for the public API. Administrators only. The key itself is
// returned once, from POST, and is never stored.

const noStore = { "cache-control": "private, no-store" };

const SCHEMA_MESSAGE =
  "API keys are not available until the database migration has been applied.";

function schemaOrFailure(
  error: unknown,
  request: Request,
  userId: string,
  message: string,
) {
  if (isMissingSchemaError(error)) {
    return NextResponse.json(
      { error: SCHEMA_MESSAGE },
      { headers: noStore, status: 503 },
    );
  }

  logRouteError(error, {
    category: "api_key_failure",
    ipAddress: getClientIpAddress(request.headers),
    message,
    path: getRequestPathname(request),
    userId,
  });

  return NextResponse.json(
    { error: "API keys could not be loaded." },
    { headers: noStore, status: 500 },
  );
}

export async function GET(request: Request) {
  const sessionResult = await requireAdminSession(request);

  if (sessionResult instanceof Response) {
    return sessionResult;
  }

  try {
    return NextResponse.json(
      { keys: await listApiKeys() },
      { headers: noStore },
    );
  } catch (error) {
    return schemaOrFailure(
      error,
      request,
      sessionResult.user.id,
      "Unexpected failure while listing API keys.",
    );
  }
}

export async function POST(request: Request) {
  const sessionResult = await requireAdminSession(request);

  if (sessionResult instanceof Response) {
    return sessionResult;
  }

  const session = sessionResult;
  const rateLimitResponse = await applyRateLimit({
    category: "api_key_create",
    key: buildRateLimitKey(["api-key-create", session.user.id]),
    limit: 20,
    request,
    userId: session.user.id,
    windowMs: 10 * 60 * 1000,
  });

  if (rateLimitResponse) {
    return rateLimitResponse;
  }

  const label = readApiKeyLabel(await request.json().catch(() => null));

  if (!label.ok) {
    return NextResponse.json(
      { error: label.error },
      { headers: noStore, status: 400 },
    );
  }

  try {
    // The key and the audit row land together. The secret is not part of
    // the audit row: it is returned from this request and then forgotten.
    const created = await withTransaction(async (tx) => {
      const key = await createApiKey(session.user.id, label.name, tx);

      await recordSystemAuditEvent(
        {
          actorEmail: session.user.email,
          actorUserId: session.user.id,
          event: "api_key_created",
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

    return NextResponse.json({ created }, { headers: noStore, status: 201 });
  } catch (error) {
    if (isMissingSchemaError(error)) {
      return NextResponse.json(
        { error: SCHEMA_MESSAGE },
        { headers: noStore, status: 503 },
      );
    }

    logRouteError(error, {
      category: "api_key_failure",
      ipAddress: getClientIpAddress(request.headers),
      message: "Unexpected failure while creating an API key.",
      path: getRequestPathname(request),
      userId: session.user.id,
    });

    return NextResponse.json(
      { error: "The API key could not be created." },
      { headers: noStore, status: 500 },
    );
  }
}
