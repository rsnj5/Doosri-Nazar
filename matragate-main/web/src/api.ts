import { AUTH_ENABLED, getIdToken } from "./auth";
import { localSimulator } from "./simulator";
import type {
  CabinetAddRequest,
  CabinetResponse,
  CabinetStockEdit,
  CatalogProduct,
  IdentificationCandidate,
  Reminder,
  ReminderInput,
  ChildProfile,
  ChildProfileInput,
  ChildSummary,
  CommitDoseRequest,
  CommitDoseResponse,
  ConflictResponse,
  EvaluateRequest,
  EvaluateResponse,
  HealthResponse,
  LanguageCode,
  LedgerResponse,
} from "./types";

const rawBaseUrl = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() ?? "";
export const API_BASE_URL = rawBaseUrl.replace(/\/+$/, "");
export const IS_LIVE_AWS = API_BASE_URL.length > 0;

export class ApiCommitError extends Error {
  status: number;
  code: string;
  currentVersion?: number;
  details: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    currentVersion?: number,
    details: Record<string, unknown> = {}
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.currentVersion = currentVersion;
    this.details = details;
  }
}

/** Unwraps a simulator result into the same success/throw shape as the live API. */
function unwrapSim<T>(
  res: { ok: true; data: T } | { ok: false; status: number; error: { code: string; message: string } & Record<string, unknown> }
): T {
  if (!res.ok) {
    throw new ApiCommitError(res.status, res.error.code, res.error.message, undefined, res.error);
  }
  return res.data;
}

async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  const token = AUTH_ENABLED ? await getIdToken() : null;
  const resp = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const text = await resp.text();
  const data = text ? JSON.parse(text) : {};
  if (!resp.ok) {
    throw new ApiCommitError(
      resp.status,
      data.code ?? "API_ERROR",
      data.message ?? `HTTP ${resp.status}`,
      data.currentVersion,
      data
    );
  }
  return data as T;
}

export async function getHealth(): Promise<HealthResponse> {
  if (!IS_LIVE_AWS) return localSimulator.getHealth();
  return fetchJson<HealthResponse>("/v1/health");
}

export async function upsertChildProfile(
  familyId: string,
  childId: string,
  input: ChildProfileInput
): Promise<ChildProfile> {
  if (!IS_LIVE_AWS) return localSimulator.upsertChildProfile(familyId, childId, input);
  return fetchJson<ChildProfile>(
    `/v1/families/${encodeURIComponent(familyId)}/children/${encodeURIComponent(childId)}`,
    { method: "PUT", body: JSON.stringify(input) }
  );
}

export async function listChildren(familyId: string): Promise<ChildSummary[]> {
  if (!IS_LIVE_AWS) return localSimulator.listChildren(familyId);
  const res = await fetchJson<{ children: ChildSummary[] }>(
    `/v1/families/${encodeURIComponent(familyId)}/children`
  );
  return res.children;
}

export async function getChildLedger(
  familyId: string,
  childId: string
): Promise<LedgerResponse> {
  if (!IS_LIVE_AWS) return localSimulator.getChildLedger(familyId, childId);
  return fetchJson<LedgerResponse>(
    `/v1/families/${encodeURIComponent(familyId)}/children/${encodeURIComponent(childId)}/ledger`
  );
}

export async function getCabinet(familyId: string): Promise<CabinetResponse> {
  if (!IS_LIVE_AWS) return localSimulator.getCabinet(familyId);
  return fetchJson<CabinetResponse>(`/v1/families/${encodeURIComponent(familyId)}/cabinet`);
}

export async function addCabinetItem(
  familyId: string,
  input: CabinetAddRequest
): Promise<CabinetResponse> {
  if (!IS_LIVE_AWS) return unwrapSim(await localSimulator.addCabinetItem(familyId, input));
  return fetchJson<CabinetResponse>(`/v1/families/${encodeURIComponent(familyId)}/cabinet`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function removeCabinetItem(
  familyId: string,
  productId: string
): Promise<CabinetResponse> {
  if (!IS_LIVE_AWS) return localSimulator.removeCabinetItem(familyId, productId);
  return fetchJson<CabinetResponse>(
    `/v1/families/${encodeURIComponent(familyId)}/cabinet/${encodeURIComponent(productId)}`,
    { method: "DELETE" }
  );
}

export async function evaluateDose(req: EvaluateRequest): Promise<EvaluateResponse> {
  if (!IS_LIVE_AWS) return unwrapSim(await localSimulator.evaluateDose(req));
  return fetchJson<EvaluateResponse>("/v1/evaluate", {
    method: "POST",
    body: JSON.stringify(req),
  });
}

export async function commitDose(req: CommitDoseRequest): Promise<CommitDoseResponse> {
  if (!IS_LIVE_AWS) {
    const res = await localSimulator.commitDose(req);
    if (!res.ok) {
      const err = res.error as ConflictResponse | { code: string; message: string };
      throw new ApiCommitError(
        res.status,
        err.code,
        err.message,
        "currentVersion" in err ? err.currentVersion : undefined
      );
    }
    return res.data;
  }
  return fetchJson<CommitDoseResponse>("/v1/doses/commit", {
    method: "POST",
    body: JSON.stringify(req),
  });
}

export async function updateCabinetItem(
  familyId: string,
  productId: string,
  changes: CabinetStockEdit
): Promise<CabinetResponse> {
  if (!IS_LIVE_AWS) return unwrapSim(await localSimulator.updateCabinetItem(familyId, productId, changes));
  return fetchJson<CabinetResponse>(
    `/v1/families/${encodeURIComponent(familyId)}/cabinet/${encodeURIComponent(productId)}`,
    { method: "PATCH", body: JSON.stringify(changes) }
  );
}

/** "Scan my cabinet": verify a label with no dose and add it. Throws 422 with candidates if unverified. */
export async function scanToCabinet(
  familyId: string,
  input: { imageBase64?: string; demoScenarioId?: string; addedBy: string }
): Promise<CabinetResponse> {
  if (!IS_LIVE_AWS) return unwrapSim(await localSimulator.scanToCabinet(familyId, input));
  return fetchJson<CabinetResponse>(`/v1/families/${encodeURIComponent(familyId)}/cabinet/scan`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function candidatesFromError(err: unknown): IdentificationCandidate[] {
  if (err instanceof ApiCommitError && Array.isArray(err.details.candidates)) {
    return err.details.candidates as IdentificationCandidate[];
  }
  return [];
}

export async function searchCatalog(query: string): Promise<CatalogProduct[]> {
  if (!IS_LIVE_AWS) return localSimulator.searchCatalog(query);
  const q = query.trim();
  const res = await fetchJson<{ products: CatalogProduct[] }>(
    q ? `/v1/catalog?q=${encodeURIComponent(q)}` : "/v1/catalog"
  );
  return res.products;
}

export async function createReminder(
  familyId: string,
  childId: string,
  input: ReminderInput
): Promise<Reminder> {
  if (!IS_LIVE_AWS) return unwrapSim(await localSimulator.createReminder(familyId, childId, input));
  return fetchJson<Reminder>(
    `/v1/families/${encodeURIComponent(familyId)}/children/${encodeURIComponent(childId)}/reminders`,
    { method: "POST", body: JSON.stringify(input) }
  );
}

export async function resolveReminder(
  familyId: string,
  childId: string,
  reminderId: string,
  input: { status: "given" | "skipped"; caregiverId: string; doseId?: string }
): Promise<Reminder> {
  if (!IS_LIVE_AWS) {
    return unwrapSim(await localSimulator.resolveReminder(familyId, childId, reminderId, input));
  }
  return fetchJson<Reminder>(
    `/v1/families/${encodeURIComponent(familyId)}/children/${encodeURIComponent(childId)}/reminders/${encodeURIComponent(reminderId)}/resolve`,
    { method: "POST", body: JSON.stringify(input) }
  );
}

// ---------------------------------------------------------------------------
// Family membership (REQ-15, live AWS only)
// ---------------------------------------------------------------------------

export interface MeResponse {
  userId: string;
  email: string;
  displayName: string;
  families: { familyId: string; displayName?: string; role?: string; joinedAt?: string }[];
}

export async function getMe(): Promise<MeResponse> {
  return fetchJson<MeResponse>("/v1/me");
}

export async function createFamily(): Promise<{ familyId: string }> {
  return fetchJson<{ familyId: string }>("/v1/families", { method: "POST", body: "{}" });
}

export async function createInvite(familyId: string): Promise<{ code: string; familyId: string; expiresAt: string }> {
  return fetchJson(`/v1/families/${encodeURIComponent(familyId)}/invites`, { method: "POST", body: "{}" });
}

export async function acceptInvite(code: string): Promise<{ familyId: string }> {
  return fetchJson(`/v1/invites/${encodeURIComponent(code.trim().toUpperCase())}/accept`, {
    method: "POST",
    body: "{}",
  });
}

export async function savePushSubscription(
  familyId: string,
  subscription: PushSubscriptionJSON,
  language: LanguageCode = "en"
): Promise<{ subscriptionId: string; familyId: string; userId: string }> {
  return fetchJson(`/v1/families/${encodeURIComponent(familyId)}/push-subscriptions`, {
    method: "POST",
    body: JSON.stringify({ subscription, language }),
  });
}

export async function deletePushSubscription(familyId: string, subscriptionId: string): Promise<void> {
  await fetchJson(
    `/v1/families/${encodeURIComponent(familyId)}/push-subscriptions/${encodeURIComponent(subscriptionId)}`,
    { method: "DELETE" }
  );
}
