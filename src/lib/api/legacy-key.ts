/** True when the request presents this fork's original `sud_` API key. */
export function usesLegacyApiKey(request: Request): boolean {
  const header = request.headers.get("authorization");
  const match = header ? /^Bearer\s+(\S+)$/i.exec(header) : null;

  return Boolean(match?.[1]?.startsWith("sud_"));
}
