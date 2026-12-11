// server/reports.ts
// レポート保存APIの共通処理（リクエスト本文の検証と、DBの行→APIの形への変換）。

/** 1件のレポートとして受け付ける最大サイズ（JSON文字列の文字数）。要員数十名でも数十KBに収まる */
export const MAX_REPORT_JSON_LENGTH = 1_000_000;

export interface ReportRow {
  id: string;
  company_id: string | null;
  client_name: string;
  period: string;
  data: string;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
}

export type ReportListRow = Omit<ReportRow, 'data'>;

/** 一覧で返す列（本体データ data は重いので含めない） */
export const REPORT_LIST_COLUMNS = 'id, company_id, client_name, period, created_at, created_by, updated_at, updated_by';

export function toSummary(row: ReportListRow) {
  return {
    id: row.id,
    companyId: row.company_id ?? null,
    clientName: row.client_name,
    period: row.period,
    createdAt: row.created_at,
    createdBy: row.created_by,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
  };
}

export interface ReportPayload {
  data: { clientName: string; period: string; members: unknown[] } & Record<string, unknown>;
  json: string;
}

/**
 * リクエスト本文 { data: ReportSummaryData, ... } を読み取り、最低限の形を確認する。
 * 形が不正なら null を返す（呼び出し側で 400 にする）。
 */
export async function readReportPayload(
  request: Request
): Promise<{ payload: ReportPayload; body: Record<string, unknown> } | null> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return null;
  }
  if (!body || typeof body !== 'object') return null;
  const data = (body as { data?: unknown }).data;
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (!Array.isArray(d.members)) return null;
  const clientName = typeof d.clientName === 'string' ? d.clientName : '';
  const period = typeof d.period === 'string' ? d.period : '';
  const json = JSON.stringify({ ...d, clientName, period });
  if (json.length > MAX_REPORT_JSON_LENGTH) return null;
  return {
    payload: { data: { ...d, clientName, period, members: d.members }, json },
    body: body as Record<string, unknown>,
  };
}
