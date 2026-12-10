// functions/api/reports/index.ts
// GET  /api/reports  … 保存済みレポートの一覧（新しく更新した順）
// POST /api/reports  … レポートを新規保存する  本文: { data: ReportSummaryData }

import { errorResponse, json } from '../../../server/types';
import type { PagesFunction } from '../../../server/types';
import { readReportPayload, toSummary } from '../../../server/reports';
import type { ReportListRow } from '../../../server/reports';

export const onRequestGet: PagesFunction = async ({ env }) => {
  const { results } = await env.DB.prepare(
    'SELECT id, client_name, period, created_at, created_by, updated_at, updated_by FROM reports ORDER BY updated_at DESC LIMIT 500'
  ).all<ReportListRow>();
  return json({ reports: results.map(toSummary) });
};

export const onRequestPost: PagesFunction = async ({ env, request, data }) => {
  const parsed = await readReportPayload(request);
  if (!parsed) return errorResponse('レポートの形式が正しくありません。', 400);
  const { payload } = parsed;

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await env.DB.prepare(
    'INSERT INTO reports (id, client_name, period, data, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  )
    .bind(id, payload.data.clientName, payload.data.period, payload.json, now, data.userEmail, now, data.userEmail)
    .run();

  return json(
    {
      report: toSummary({
        id,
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
