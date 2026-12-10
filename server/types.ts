// server/types.ts
// Cloudflare Pages Functions（functions/ 配下）で使う型。
// @cloudflare/workers-types を入れずに済むよう、このアプリで使う範囲だけを定義している。
// functions/ の中に置くと関数のルートとして扱われてしまうため、共有コードは server/ に置く。

export interface D1Result {
  meta: { changes: number };
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
}

export interface Env {
  /** D1 データベース（Pages プロジェクトの設定でバインドする） */
  DB: D1Database;
  /** Cloudflare Access のチームドメイン（例: https://neighbors.cloudflareaccess.com） */
  ACCESS_TEAM_DOMAIN: string;
  /** Cloudflare Access アプリケーションの AUD タグ */
  ACCESS_AUD: string;
  /** ログインを許可するメールアドレスのドメイン（例: oneness-group.jp） */
  ALLOWED_EMAIL_DOMAIN: string;
}

/** ミドルウェアで認証済みのユーザー情報を後続の関数へ渡すための入れ物 */
export interface AuthData extends Record<string, unknown> {
  userEmail: string;
}

export interface EventContext<E, P extends string, D> {
  request: Request;
  env: E;
  params: Record<P, string | string[]>;
  data: D;
  next: () => Promise<Response>;
  waitUntil: (promise: Promise<unknown>) => void;
}

export type PagesFunction<E = Env, P extends string = string, D extends Record<string, unknown> = AuthData> = (
  context: EventContext<E, P, D>
) => Response | Promise<Response>;

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export function errorResponse(message: string, status: number): Response {
  return json({ error: message }, status);
}
