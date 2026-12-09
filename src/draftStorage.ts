// draftStorage.ts
// 編集中のレポートをブラウザ（localStorage）に一時保存する。
// React の画面内の状態はタブを閉じる・再読み込みする・画面が落ちると消えてしまうため、
// 編集のたびに保存しておき、次に開いたときアップロード画面から「続きから再開」できるようにする。
// 保存先はこのブラウザだけ（サーバーには送らない）。保存は1件分で、新しく読み込むと上書きされる。

import type { ReportSummaryData } from './types';

// 保存形式を変えるときはキーの末尾を上げる（古い形式のデータを誤って読み込まないため）
const STORAGE_KEY = 'ssp-report-draft-v1';

export interface ReportDraft {
  /** 保存日時（ISO 8601） */
  savedAt: string;
  /** 編集モードで作業していたか（再開時に同じモードで開くため） */
  isEditing: boolean;
  data: ReportSummaryData;
}

function isReportDraft(value: unknown): value is ReportDraft {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<ReportDraft>;
  return (
    typeof v.savedAt === 'string' &&
    typeof v.isEditing === 'boolean' &&
    !!v.data &&
    typeof v.data === 'object' &&
    Array.isArray(v.data.members)
  );
}

/** 一時保存を読み込む。保存がない・壊れている・ブラウザが保存を許可していない場合は null */
export function loadDraft(): ReportDraft | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isReportDraft(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** 一時保存する。保存できたら保存日時を、できなかったら null を返す（容量超過・保存禁止の設定など） */
export function saveDraft(data: ReportSummaryData, isEditing: boolean): string | null {
  const savedAt = new Date().toISOString();
  try {
    const draft: ReportDraft = { savedAt, isEditing, data };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
    return savedAt;
  } catch {
    return null;
  }
}

/** 一時保存を削除する */
export function clearDraft(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // 保存が禁止されている環境では、消すものもないため何もしない
  }
}

/** 「12/9 15:30」形式の表示用文字列 */
export function formatSavedAt(savedAt: string): string {
  const d = new Date(savedAt);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}
