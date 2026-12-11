// reportsApi.ts
// レポート保存API（functions/api/reports）を呼び出す。
// サーバー側は Cloudflare Access でログインを確認しているため、ここでは認証情報を扱わない
// （ブラウザが Access のログインCookieを自動で付けて送る）。

import type { ReportSummaryData } from './types';

export interface SavedReportSummary {
  id: string;
  companyId: string | null;
  clientName: string;
  period: string;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
}

export interface SavedReport extends SavedReportSummary {
  data: ReportSummaryData;
}

export class ApiError extends Error {
  status: number;
  /** 409（他の人が先に更新）のとき、DB上の最新の更新情報 */
  latest?: SavedReportSummary;

  constructor(message: string, status: number, latest?: SavedReportSummary) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.latest = latest;
  }
}

const UNREACHABLE_MESSAGE =
  '保存サーバーに接続できませんでした。ページを再読み込みしてください（ログインの有効期限が切れた可能性があります）。';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    });
  } catch {
    // ログイン切れで Access のログイン画面へ転送された場合も、ブラウザからはここ（通信エラー）に見える
    throw new ApiError(UNREACHABLE_MESSAGE, 0);
  }

  // APIが無い環境（ローカルの開発サーバーなど）では index.html が返ってくるため、JSON以外は接続失敗として扱う
  const isJson = (res.headers.get('content-type') ?? '').includes('application/json');
  if (!isJson) throw new ApiError(UNREACHABLE_MESSAGE, res.status);

  const body = (await res.json()) as { error?: string; report?: SavedReportSummary } & T;
  if (!res.ok) {
    throw new ApiError(body.error ?? `保存サーバーでエラーが発生しました（${res.status}）`, res.status, body.report);
  }
  return body;
}

export async function listReports(): Promise<SavedReportSummary[]> {
  const body = await request<{ reports: SavedReportSummary[] }>('/api/reports');
  return body.reports;
}

export async function getReport(id: string): Promise<SavedReport> {
  const body = await request<{ report: SavedReport }>(`/api/reports/${encodeURIComponent(id)}`);
  return body.report;
}

export async function createReport(
  data: ReportSummaryData,
  options?: { keepalive?: boolean; companyId?: string | null }
): Promise<SavedReportSummary> {
  const body = await request<{ report: SavedReportSummary }>('/api/reports', {
    method: 'POST',
    body: JSON.stringify({ data, companyId: options?.companyId ?? null }),
    keepalive: options?.keepalive,
  });
  return body.report;
}

export async function updateReport(
  id: string,
  data: ReportSummaryData,
  baseUpdatedAt: string | null,
  options?: { keepalive?: boolean }
): Promise<SavedReportSummary> {
  const body = await request<{ report: SavedReportSummary }>(`/api/reports/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify({ data, baseUpdatedAt }),
    keepalive: options?.keepalive,
  });
  return body.report;
}

export async function deleteReport(id: string): Promise<void> {
  await request<{ ok: true }>(`/api/reports/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// ---- 企業（顧客） ----

/** 企業ごとに残す要員の名簿（月をまたいで変わりにくい項目だけ） */
export interface RosterMember {
  id: string;
  name: string;
  proposalUnitPrice?: number;
  supportFee?: number;
  salesStartDate?: string;
}

export interface CompanySummary {
  id: string;
  name: string;
  providerName: string;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  reportCount: number;
  lastPeriod: string | null;
}

export interface CompanyDetail extends CompanySummary {
  members: RosterMember[];
}

export async function listCompanies(): Promise<CompanySummary[]> {
  const body = await request<{ companies: CompanySummary[] }>('/api/companies');
  return body.companies;
}

export async function getCompany(id: string): Promise<{ company: CompanyDetail; reports: SavedReportSummary[] }> {
  return request<{ company: CompanyDetail; reports: SavedReportSummary[] }>(`/api/companies/${encodeURIComponent(id)}`);
}

export async function createCompany(input: { name: string; providerName?: string; members?: RosterMember[] }): Promise<CompanyDetail> {
  const body = await request<{ company: CompanyDetail }>('/api/companies', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return body.company;
}

export async function updateCompany(
  id: string,
  input: { name: string; providerName?: string; members: RosterMember[] }
): Promise<CompanyDetail> {
  const body = await request<{ company: CompanyDetail }>(`/api/companies/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
  return body.company;
}

export async function deleteCompany(id: string): Promise<void> {
  await request<{ ok: true }>(`/api/companies/${encodeURIComponent(id)}`, { method: 'DELETE' });
}
