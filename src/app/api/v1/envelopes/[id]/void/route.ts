import { usesLegacyApiKey } from "@/lib/api/legacy-key";
import { POST as legacyPOST } from "@/lib/api/legacy-void";
import { POST as upstreamPOST } from "@/lib/api/upstream-void-route";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context) {
  return usesLegacyApiKey(request)
    ? legacyPOST(request, context)
    : upstreamPOST(request, context);
}
