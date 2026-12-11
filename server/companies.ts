// server/companies.ts
// 企業（顧客）APIの共通処理。

/** 名簿として残す要員の項目。提案数などの毎月変わる数字や、月ごとのコメントは残さない */
const ROSTER_FIELDS = ['id', 'name', 'proposalUnitPrice', 'supportFee', 'salesStartDate'] as const;

const MAX_COMPANY_JSON_LENGTH = 200_000;

export interface CompanyRow {
  id: string;
  name: string;
  provider_name: string;
  members: string;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
}

export interface CompanyListRow extends Omit<CompanyRow, 'members'> {
  report_count: number;
  last_period: string | null;
}

export function toCompanySummary(row: Omit<CompanyRow, 'members'> & Partial<CompanyListRow>) {
  return {
    id: row.id,
    name: row.name,
    providerName: row.provider_name,
    createdAt: row.created_at,
    createdBy: row.created_by,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
    reportCount: row.report_count ?? 0,
    lastPeriod: row.last_period ?? null,
  };
}

/** 要員の配列から、名簿として残す項目だけを取り出す */
export function toRoster(members: unknown): Record<string, unknown>[] | null {
  if (!Array.isArray(members)) return null;
  const roster: Record<string, unknown>[] = [];
  for (const m of members) {
    if (!m || typeof m !== 'object') return null;
    const src = m as Record<string, unknown>;
    const item: Record<string, unknown> = {};
    for (const key of ROSTER_FIELDS) {
      if (src[key] !== undefined && src[key] !== null && src[key] !== '') item[key] = src[key];
    }
    if (typeof item.name !== 'string') item.name = '';
    if (typeof item.id !== 'string') item.id = crypto.randomUUID();
    roster.push(item);
  }
  return roster;
}

export interface CompanyPayload {
  name: string;
  providerName: string;
  rosterJson: string;
}

/** 本文 { name, providerName?, members? } を読み取る。形が不正なら null */
export async function readCompanyPayload(request: Request): Promise<CompanyPayload | null> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return null;
  }
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name) return null;
  const providerName = typeof b.providerName === 'string' ? b.providerName.trim() : '';
  const roster = toRoster(b.members ?? []);
  if (!roster) return null;
  const rosterJson = JSON.stringify(roster);
  if (rosterJson.length > MAX_COMPANY_JSON_LENGTH) return null;
  return { name, providerName, rosterJson };
}
