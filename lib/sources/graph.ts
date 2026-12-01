/**
 * A small Microsoft Graph client: GET only (HitList is read-only), one polite retry when throttled.
 * Sources take a GraphCall rather than a token, so tests can pass a fake that returns canned responses.
 */
const GRAPH = "https://graph.microsoft.com/v1.0";

export type GraphCall = <T = any>(path: string, params?: Record<string, string>, headers?: Record<string, string>) => Promise<T>;

export class GraphError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Graph wants %20 for spaces in $filter and $search, not "+". */
function query(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k).replace(/%24/g, "$")}=${encodeURIComponent(v)}`)
    .join("&");
}

export function graphClient(accessToken: string): GraphCall {
  return async function call(path, params = {}, headers = {}) {
    const qs = query(params);
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetch(`${GRAPH}${path}${qs ? `?${qs}` : ""}`, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json", ...headers },
        cache: "no-store",
      });
      if ((res.status === 429 || res.status === 503) && attempt === 0) {
        const wait = Math.min(10, Number(res.headers.get("retry-after") ?? 2));
        await new Promise((r) => setTimeout(r, wait * 1000));
        continue;
      }
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const code = body?.error?.code ?? `http_${res.status}`;
        throw new GraphError(res.status, code, `Microsoft Graph ${res.status} ${code}: ${body?.error?.message ?? ""}`.trim());
      }
      return body;
    }
    throw new GraphError(429, "throttled", "Microsoft Graph 429: still throttled after retrying");
  };
}
