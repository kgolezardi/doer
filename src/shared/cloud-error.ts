/** Structured failures shared by the transport, upload queue and Edge API. */
export type FailureKind = 'auth' | 'retry' | 'revision' | 'permanent' | 'stale';
export class CloudError extends Error {
  constructor(message: string, readonly status = 0, readonly code = 'network_error', readonly retryAfterMs?: number) { super(message); this.name = 'CloudError'; }
  get kind(): FailureKind {
    if (this.code === 'workspace_changed') return 'stale';
    if (this.status === 401) return 'auth';
    if (this.code === '40001' || this.code === 'revision_changed') return 'revision';
    if (!this.status || this.status === 408 || this.status === 425 || this.status === 429 || this.status >= 500) return 'retry';
    return 'permanent';
  }
}
export const cloudFailure = (error: unknown): CloudError => error instanceof CloudError ? error : new CloudError(error instanceof Error ? error.message : String(error));
export async function readCloudResponse<T>(response: Response): Promise<T> {
  const raw = await response.text();
  let body: unknown;
  let parsed = false;
  try { body = JSON.parse(raw); parsed = true; } catch { /* Gateways can send HTML or plain text. Never retain that body. */ }
  if (!response.ok) {
    const retry = response.headers.get('retry-after');
    const retryAfterMs = retry ? Math.max(0, /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()) : undefined;
    throw new CloudError(String((body as Record<string, unknown> | null)?.error ?? (body as Record<string, unknown> | null)?.message ?? `Cloud request failed (${response.status}).`), response.status, String((body as Record<string, unknown> | null)?.code ?? `http_${response.status}`), retryAfterMs);
  }
  if (!parsed) throw new CloudError('Cloud returned an invalid response.', 502, 'invalid_response');
  return body as T;
}
