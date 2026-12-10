// server/accessAuth.ts
// Cloudflare Access が発行するログイン証明（JWT）を検証する。
// Access を通ったリクエストには Cf-Access-Jwt-Assertion ヘッダーが付く。ヘッダーの有無だけで判断すると、
// Access の外（保護し忘れたプレビューURLなど）から偽のヘッダーを付けて呼ばれた場合に防げないため、
// Access の公開鍵で署名を確かめ、宛先（AUD）・発行元・有効期限・メールドメインまで確認する。

interface AccessJwtHeader {
  alg: string;
  kid: string;
}

interface AccessJwtPayload {
  aud: string | string[];
  email?: string;
  exp: number;
  iss: string;
}

interface Jwk extends JsonWebKey {
  kid: string;
}

// 公開鍵は頻繁に変わらないため、同じ実行環境の中では1時間キャッシュする
const KEY_CACHE_MS = 60 * 60 * 1000;
let keyCache: { teamDomain: string; fetchedAt: number; keys: Map<string, CryptoKey> } | null = null;

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  const base64 = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function decodeJsonPart<T>(part: string): T {
  return JSON.parse(new TextDecoder().decode(base64UrlToBytes(part))) as T;
}

async function getSigningKeys(teamDomain: string, forceRefresh = false): Promise<Map<string, CryptoKey>> {
  const now = Date.now();
  if (!forceRefresh && keyCache && keyCache.teamDomain === teamDomain && now - keyCache.fetchedAt < KEY_CACHE_MS) {
    return keyCache.keys;
  }
  const res = await fetch(`${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access の公開鍵を取得できませんでした（${res.status}）`);
  const body = (await res.json()) as { keys?: Jwk[] };
  const keys = new Map<string, CryptoKey>();
  for (const jwk of body.keys ?? []) {
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, [
      'verify',
    ]);
    keys.set(jwk.kid, key);
  }
  keyCache = { teamDomain, fetchedAt: now, keys };
  return keys;
}

function readToken(request: Request): string | null {
  const header = request.headers.get('Cf-Access-Jwt-Assertion');
  if (header) return header;
  const cookie = request.headers.get('Cookie') ?? '';
  const match = cookie.match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  return match ? match[1] : null;
}

export interface AccessConfig {
  teamDomain: string;
  aud: string;
  allowedEmailDomain: string;
}

/** 検証に成功したらログイン中のメールアドレスを、失敗したら null を返す */
export async function verifyAccessRequest(request: Request, config: AccessConfig): Promise<string | null> {
  const teamDomain = config.teamDomain.replace(/\/+$/, '');
  if (!teamDomain || !config.aud || !config.allowedEmailDomain) return null;

  const token = readToken(request);
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  let header: AccessJwtHeader;
  let payload: AccessJwtPayload;
  try {
    header = decodeJsonPart<AccessJwtHeader>(parts[0]);
    payload = decodeJsonPart<AccessJwtPayload>(parts[1]);
  } catch {
    return null;
  }
  if (header.alg !== 'RS256') return null;

  let keys = await getSigningKeys(teamDomain);
  let key = keys.get(header.kid);
  if (!key) {
    // 鍵の入れ替え直後に備えて一度だけ取り直す
    keys = await getSigningKeys(teamDomain, true);
    key = keys.get(header.kid);
  }
  if (!key) return null;

  const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, base64UrlToBytes(parts[2]), signed);
  if (!valid) return null;

  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(config.aud)) return null;
  if (payload.iss !== teamDomain) return null;
  if (typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now()) return null;

  const email = payload.email?.toLowerCase() ?? '';
  const domain = config.allowedEmailDomain.toLowerCase().replace(/^@/, '');
  if (!email.endsWith(`@${domain}`)) return null;
  return email;
}
