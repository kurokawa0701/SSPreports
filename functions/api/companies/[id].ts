// functions/api/companies/[id].ts
// GET    /api/companies/:id … 企業の情報（要員の名簿）と、その企業のレポート一覧
// PUT    /api/companies/:id … 企業名・作成会社名・要員の名簿を更新する  本文: { name, providerName?, members }
// DELETE /api/companies/:id … 企業と、その企業のレポートをすべて削除する

import { errorResponse, json } from '../../../server/types';
import type { Env, PagesFunction } from '../../../server/types';
import { readCompanyPayload, toCompanySummary } from '../../../server/companies';
import type { CompanyRow } from '../../../server/companies';
import { REPORT_LIST_COLUMNS, toSummary } from '../../../server/reports';
import type { ReportListRow } from '../../../server/reports';

type IdParam = 'id';

function getId(params: Record<IdParam, string | string[]>): string {
  const id = params.id;
  return Array.isArray(id) ? (id[0] ?? '') : id;
}



export const onRequestGet: PagesFunction<Env, IdParam> = async ({ env, params }) => {
  const id = getId(params);
  const row = await env.DB.prepare('SELECT * FROM companies WHERE id = ?').bind(id).first<CompanyRow>();
  if (!row) return errorResponse('企業が見つかりません。削除された可能性があります。', 404);
  const { results } = await env.DB.prepare(
    `SELECT ${REPORT_LIST_COLUMNS} FROM reports WHERE company_id = ? ORDER BY updated_at DESC LIMIT 500`
  )
    .bind(id)
    .all<ReportListRow>();
  let members: unknown[] = [];
  try {
    const parsed: unknown = JSON.parse(row.members);
    if (Array.isArray(parsed)) members = parsed;
  } catch {
    members = [];
  }
  return json({
    company: { ...toCompanySummary({ ...row, report_count: results.length }), members },
    reports: results.map(toSummary),
  });
};

export const onRequestPut: PagesFunction<Env, IdParam> = async ({ env, params, request, data }) => {
  const id = getId(params);
  const payload = await readCompanyPayload(request);
  if (!payload) return errorResponse('企業名を入力してください。', 400);

  const sameName = await env.DB.prepare('SELECT id FROM companies WHERE name = ? AND id <> ?')
    .bind(payload.name, id)
    .first<{ id: string }>();
  if (sameName) return errorResponse(`「${payload.name}」は別の企業として登録されています。`, 409);

  const now = new Date().toISOString();
  const result = await env.DB.prepare(
    'UPDATE companies SET name = ?, provider_name = ?, members = ?, updated_at = ?, updated_by = ? WHERE id = ?'
  )
    .bind(payload.name, payload.providerName, payload.rosterJson, now, data.userEmail, id)
    .run();
  if (result.meta.changes === 0) return errorResponse('企業が見つかりません。削除された可能性があります。', 404);

  const row = await env.DB.prepare('SELECT * FROM companies WHERE id = ?').bind(id).first<CompanyRow>();
  if (!row) return errorResponse('企業が見つかりません。', 404);
  return json({ company: { ...toCompanySummary(row), members: JSON.parse(row.members) as unknown[] } });
};

export const onRequestDelete: PagesFunction<Env, IdParam> = async ({ env, params }) => {
  const id = getId(params);
  await env.DB.prepare('DELETE FROM reports WHERE company_id = ?').bind(id).run();
  const result = await env.DB.prepare('DELETE FROM companies WHERE id = ?').bind(id).run();
  if (result.meta.changes === 0) return errorResponse('企業が見つかりません。', 404);
  return json({ ok: true });
};
