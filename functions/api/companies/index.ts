// functions/api/companies/index.ts
// GET  /api/companies … 企業の一覧（レポート件数・最新の期間つき。最近更新した順）
// POST /api/companies … 企業を追加する  本文: { name, providerName?, members? }

import { errorResponse, json } from '../../../server/types';
import type { PagesFunction } from '../../../server/types';
import { readCompanyPayload, toCompanySummary } from '../../../server/companies';
import type { CompanyListRow } from '../../../server/companies';

export const onRequestGet: PagesFunction = async ({ env }) => {
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.name, c.provider_name, c.created_at, c.created_by, c.updated_at, c.updated_by,
            (SELECT COUNT(*) FROM reports r WHERE r.company_id = c.id) AS report_count,
            (SELECT r.period FROM reports r WHERE r.company_id = c.id ORDER BY r.updated_at DESC LIMIT 1) AS last_period
       FROM companies c
      ORDER BY c.updated_at DESC
      LIMIT 500`
  ).all<CompanyListRow>();
  return json({ companies: results.map(toCompanySummary) });
};

export const onRequestPost: PagesFunction = async ({ env, request, data }) => {
  const payload = await readCompanyPayload(request);
  if (!payload) return errorResponse('企業名を入力してください。', 400);

  const existing = await env.DB.prepare('SELECT id FROM companies WHERE name = ?').bind(payload.name).first<{ id: string }>();
  if (existing) return errorResponse(`「${payload.name}」はすでに登録されています。一覧から選んでください。`, 409);

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await env.DB.prepare(
    'INSERT INTO companies (id, name, provider_name, members, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  )
    .bind(id, payload.name, payload.providerName, payload.rosterJson, now, data.userEmail, now, data.userEmail)
    .run();

  return json(
    {
      company: {
        ...toCompanySummary({
          id,
          name: payload.name,
          provider_name: payload.providerName,
          created_at: now,
          created_by: data.userEmail,
          updated_at: now,
          updated_by: data.userEmail,
        }),
        members: JSON.parse(payload.rosterJson) as unknown[],
      },
    },
    201
  );
};
