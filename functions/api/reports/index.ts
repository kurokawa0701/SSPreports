// functions/api/reports/index.ts
// GET  /api/reports  … 保存済みレポートの一覧（新しく更新した順）
// POST /api/reports  … レポートを新規保存する  本文: { data: ReportSummaryData, companyId?: string }

import { errorResponse, json } from '../../../server/types';
import type { PagesFunction } from '../../../server/types';
import { REPORT_LIST_COLUMNS, readReportPayload, toSummary } from '../../../server/reports';
import type { ReportListRow } from '../../../server/reports';

export const onRequestGet: PagesFunction = async ({ env }) => {
  const { results } = await env.DB.prepare(
    `SELECT ${REPORT_LIST_COLUMNS} FROM reports ORDER BY updated_at DESC LIMIT 500`
  ).all<ReportListRow>();
  return json({ reports: results.map(toSummary) });
};

export const onRequestPost: PagesFunction = async ({ env, request, data }) => {
  const parsed = await readReportPayload(request);
  if (!parsed) return errorResponse('レポートの形式が正しくありません。', 400);
  const { payload, body } = parsed;

  const companyId = typeof body.companyId === 'string' && body.companyId ? body.companyId : null;
  if (companyId) {
    const company = await env.DB.prepare('SELECT id FROM companies WHERE id = ?').bind(companyId).first<{ id: string }>();
    if (!company) return errorResponse('企業が見つかりません。削除された可能性があります。', 404);
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await env.DB.prepare(
    'INSERT INTO reports (id, company_id, client_name, period, data, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  )
    .bind(id, companyId, payload.data.clientName, payload.data.period, payload.json, now, data.userEmail, now, data.userEmail)
    .run();

  return json(
    {
      report: toSummary({
        id,
        company_id: companyId,
        client_name: payload.data.clientName,
        period: payload.data.period,
        created_at: now,
        created_by: data.userEmail,
        updated_at: now,
        updated_by: data.userEmail,
      }),
    },
    201
  );
};
