import { usesLegacyApiKey } from "@/lib/api/legacy-key";
import {
  GET as legacyGET,
  POST as legacyPOST,
} from "@/lib/api/legacy-envelopes";
import {
  GET as upstreamGET,
  POST as upstreamPOST,
} from "@/lib/api/upstream-envelopes-route";

// sud_ keys keep this fork's original JSON API. sdk_ keys use SignuDoc's
// public API from v0.10.0.
export async function GET(request: Request) {
  return usesLegacyApiKey(request) ? legacyGET(request) : upstreamGET(request);
}

export async function POST(request: Request) {
  return usesLegacyApiKey(request)
    ? legacyPOST(request)
    : upstreamPOST(request);
}
