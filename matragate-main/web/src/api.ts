import { localSimulator } from "./simulator";
import type {
  CabinetItemInput,
  CabinetResponse,
  ChildProfile,
  ChildProfileInput,
  CommitDoseRequest,
  CommitDoseResponse,
  ConflictResponse,
  EvaluateRequest,
  EvaluateResponse,
  HealthResponse,
  LedgerResponse,
} from "./types";

const rawBaseUrl = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() ?? "";
export const API_BASE_URL = rawBaseUrl.replace(/\/+$/, "");
export const IS_LIVE_AWS = API_BASE_URL.length > 0;

export class ApiCommitError extends Error {
  status: number;
  code: string;
  currentVersion?: number;

  constructor(status: number, code: string, message: string, currentVersion?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.currentVersion = currentVersion;
  }
}

async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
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
      data.currentVersion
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
  input: CabinetItemInput
): Promise<CabinetResponse> {
  if (!IS_LIVE_AWS) return localSimulator.addCabinetItem(familyId, input);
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
  if (!IS_LIVE_AWS) return localSimulator.evaluateDose(req);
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
