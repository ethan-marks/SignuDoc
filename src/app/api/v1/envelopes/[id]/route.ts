import { usesLegacyApiKey } from "@/lib/api/legacy-key";
import { GET as legacyGET } from "@/lib/api/legacy-envelope";
import {
  DELETE as upstreamDELETE,
  GET as upstreamGET,
} from "@/lib/api/upstream-envelope-route";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  return usesLegacyApiKey(request)
    ? legacyGET(request, context)
    : upstreamGET(request, context);
}

export async function DELETE(request: Request, context: Context) {
  return upstreamDELETE(request, context);
}
