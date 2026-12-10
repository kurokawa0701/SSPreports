// functions/api/_middleware.ts
// /api/* へのすべてのリクエストで、Cloudflare Access のログインを確認する。
// ログインしていない・許可されていないドメインの場合は 401 を返し、データベースには触れさせない。

import { verifyAccessRequest } from '../../server/accessAuth';
import { errorResponse } from '../../server/types';
import type { PagesFunction } from '../../server/types';

export const onRequest: PagesFunction = async (context) => {
  const { env, request } = context;
  if (!env.DB) return errorResponse('データベースが設定されていません。', 503);

  let email: string | null;
  try {
    email = await verifyAccessRequest(request, {
      teamDomain: env.ACCESS_TEAM_DOMAIN ?? '',
      aud: env.ACCESS_AUD ?? '',
      allowedEmailDomain: env.ALLOWED_EMAIL_DOMAIN ?? '',
    });
  } catch {
    return errorResponse('ログイン情報を確認できませんでした。時間をおいて再度お試しください。', 503);
  }
  if (!email) return errorResponse('ログインが必要です。ページを再読み込みしてログインしてください。', 401);

  context.data.userEmail = email;
  return context.next();
};
