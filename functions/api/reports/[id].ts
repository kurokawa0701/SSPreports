// functions/api/reports/[id].ts
// GET    /api/reports/:id … 1件のレポート（本体データ込み）
// PUT    /api/reports/:id … 上書き保存  本文: { data: ReportSummaryData, baseUpdatedAt?: string }
// DELETE /api/reports/:id … 削除
//
// PUT の baseUpdatedAt は「最後に読み込んだ／保存した時点の更新日時」。DB側の更新日時と違えば、
// その間に別の人（または別のタブ）が保存しているため、上書きせず 409 を返す。

import { errorResponse, json } from '../../../server/types';
import type { Env, PagesFunction } from '../../../server/types';
import { readReportPayload, toSummary } from '../../../server/reports';
import type { ReportListRow, ReportRow } from '../../../server/reports';

type IdParam = 'id';

function getId(params: Record<IdParam, string | string[]>): string {
  const id = params.id;
  return Array.isArray(id) ? (id[0] ?? '') : id;
}

export const onRequestGet: PagesFunction<Env, IdParam> = async ({ env, params }) => {
  const row = await env.DB.prepare('SELECT * FROM reports WHERE id = ?').bind(getId(params)).first<ReportRow>();
  if (!row) return errorResponse('レポートが見つかりません。削除された可能性があります。', 404);
  let data: unknown;
  try {
    data = JSON.parse(row.data);
  } catch {
    return errorResponse('保存されているデータが壊れています。', 500);
  }
  return json({ report: { ...toSummary(row), data } });
};

export const onRequestPut: PagesFunction<Env, IdParam> = async ({ env, params, request, data }) => {
  const id = getId(params);
  const parsed = await readReportPayload(request);
  if (!parsed) return errorResponse('レポートの形式が正しくありません。', 400);
  const { payload, body } = parsed;
  const baseUpdatedAt = typeof body.baseUpdatedAt === 'string' ? body.baseUpdatedAt : null;

  const now = new Date().toISOString();
  // 更新日時の一致を UPDATE の条件に含めることで、確認と書き込みの間に割り込まれても上書きしない
  const result = baseUpdatedAt
    ? await env.DB.prepare(
        'UPDATE reports SET client_name = ?, period = ?, data = ?, updated_at = ?, updated_by = ? WHERE id = ? AND updated_at = ?'
      )
        .bind(payload.data.clientName, payload.data.period, payload.json, now, data.userEmail, id, baseUpdatedAt)
        .run()
    : await env.DB.prepare(
        'UPDATE reports SET client_name = ?, period = ?, data = ?, updated_at = ?, updated_by = ? WHERE id = ?'
      )
        .bind(payload.data.clientName, payload.data.period, payload.json, now, data.userEmail, id)
        .run();

  if (result.meta.changes === 0) {
    const current = await env.DB.prepare(
      'SELECT id, client_name, period, created_at, created_by, updated_at, updated_by FROM reports WHERE id = ?'
    )
      .bind(id)
      .first<ReportListRow>();
    if (!current) return errorResponse('レポートが見つかりません。削除された可能性があります。', 404);
    return json(
      {
        error: `${current.updated_by || '別の人'}さんが先に更新しています。最新の内容を開き直してから編集してください。`,
        report: toSummary(current),
      },
      409
    );
  }

  const row = await env.DB.prepare(
    'SELECT id, client_name, period, created_at, created_by, updated_at, updated_by FROM reports WHERE id = ?'
  )
    .bind(id)
    .first<ReportListRow>();
  return json({ report: row ? toSummary(row) : null });
};

export const onRequestDelete: PagesFunction<Env, IdParam> = async ({ env, params }) => {
  const result = await env.DB.prepare('DELETE FROM reports WHERE id = ?').bind(getId(params)).run();
  if (result.meta.changes === 0) return errorResponse('レポートが見つかりません。', 404);
  return json({ ok: true });
};
