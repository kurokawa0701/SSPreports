// useReportAutosave.ts
// 編集中のレポートを保存サーバーへ自動保存する。
// ・編集のたびにブラウザへ控えを残し（draftStorage）、入力が止まって少し経ってからサーバーへ保存する。
//   1文字ごとに保存すると無駄な通信が増えるため、まとめて保存する。
// ・保存中に次の変更が来たら、保存が終わってからもう一度保存する（新規作成が二重にならないよう、保存は1本ずつ）。
// ・他の人が先に更新していた場合（409）は上書きせず止め、開き直すよう案内する。

import { useCallback, useRef, useState } from 'react';
import type { ReportSummaryData } from './types';
import { ApiError, createReport, updateReport } from './reportsApi';
import { clearDraft, saveDraft } from './draftStorage';

/** 入力が止まってから保存するまでの待ち時間 */
const SAVE_DELAY_MS = 1500;

export type SaveStatus =
  | { state: 'idle' }
  | { state: 'saving' }
  | { state: 'saved'; at: string }
  | { state: 'error'; message: string }
  | { state: 'conflict'; message: string };

interface AutosaveState {
  /** 開き直すたびに増やす。前のレポートの保存結果が、次に開いたレポートの状態を書き換えないようにするため */
  generation: number;
  reportId: string | null;
  baseUpdatedAt: string | null;
  latest: { data: ReportSummaryData; isEditing: boolean } | null;
  /** サーバーに未保存の変更があるか */
  dirty: boolean;
  conflicted: boolean;
  saving: Promise<void> | null;
  timer: number | null;
}

export function useReportAutosave() {
  const [status, setStatus] = useState<SaveStatus>({ state: 'idle' });
  const stateRef = useRef<AutosaveState>({
    generation: 0,
    reportId: null,
    baseUpdatedAt: null,
    latest: null,
    dirty: false,
    conflicted: false,
    saving: null,
    timer: null,
  });
  const persistRef = useRef<(options?: { keepalive?: boolean }) => Promise<void>>(async () => {});

  const clearTimer = () => {
    const s = stateRef.current;
    if (s.timer !== null) {
      window.clearTimeout(s.timer);
      s.timer = null;
    }
  };

  const schedule = () => {
    clearTimer();
    stateRef.current.timer = window.setTimeout(() => void persistRef.current(), SAVE_DELAY_MS);
  };

  const persist = useCallback(async (options?: { keepalive?: boolean }) => {
    const s = stateRef.current;
    clearTimer();
    while (s.saving) await s.saving;
    if (!s.dirty || !s.latest || s.conflicted) return;

    const generation = s.generation;
    const { data, isEditing } = s.latest;
    s.dirty = false;
    setStatus({ state: 'saving' });

    let succeeded = false;
    const run = (async () => {
      try {
        const saved = s.reportId
          ? await updateReport(s.reportId, data, s.baseUpdatedAt, options)
          : await createReport(data, options);
        if (s.generation !== generation) return;
        s.reportId = saved.id;
        s.baseUpdatedAt = saved.updatedAt;
        succeeded = true;
        if (s.dirty && s.latest) {
          // 保存中にさらに編集されていたら、新しいIDで控えを残し直す
          saveDraft({ ...s.latest, reportId: s.reportId, baseUpdatedAt: s.baseUpdatedAt });
        } else {
          clearDraft();
        }
        setStatus({ state: 'saved', at: saved.updatedAt });
      } catch (e) {
        if (s.generation !== generation) return;
        s.dirty = true;
        saveDraft({ data, isEditing, reportId: s.reportId, baseUpdatedAt: s.baseUpdatedAt });
        if (e instanceof ApiError && e.status === 409) {
          s.conflicted = true;
          setStatus({ state: 'conflict', message: e.message });
        } else {
          setStatus({
            state: 'error',
            message: e instanceof Error ? e.message : '保存サーバーに保存できませんでした。',
          });
        }
      }
    })();
    s.saving = run;
    try {
      await run;
    } finally {
      s.saving = null;
    }
    if (succeeded && s.dirty && !s.conflicted && s.generation === generation) schedule();
  }, []);
  persistRef.current = persist;

  /** レポートを開いたとき（新規・ファイル読み込み・保存済みを開く・再開）に呼ぶ */
  const begin = useCallback((reportId: string | null, baseUpdatedAt: string | null) => {
    clearTimer();
    const s = stateRef.current;
    s.generation += 1;
    s.reportId = reportId;
    s.baseUpdatedAt = baseUpdatedAt;
    s.latest = null;
    s.dirty = false;
    s.conflicted = false;
    setStatus(reportId && baseUpdatedAt ? { state: 'saved', at: baseUpdatedAt } : { state: 'idle' });
  }, []);

  /** 画面で内容が変わるたびに呼ぶ */
  const handleChange = useCallback((data: ReportSummaryData, isEditing: boolean) => {
    const s = stateRef.current;
    s.latest = { data, isEditing };
    s.dirty = true;
    saveDraft({ data, isEditing, reportId: s.reportId, baseUpdatedAt: s.baseUpdatedAt });
    if (s.conflicted) return;
    schedule();
  }, []);

  /** 未保存の変更をすぐに保存する。すべて保存できていれば true */
  const flush = useCallback(async (options?: { keepalive?: boolean }) => {
    await persist(options);
    return !stateRef.current.dirty;
  }, [persist]);

  /** 開いているレポートとの紐づけを外す（「サンプルデータに戻す」で、元のレポートを上書きしないため） */
  const detach = useCallback(() => {
    clearTimer();
    const s = stateRef.current;
    s.generation += 1;
    s.reportId = null;
    s.baseUpdatedAt = null;
    s.latest = null;
    s.dirty = false;
    s.conflicted = false;
    clearDraft();
    setStatus({ state: 'idle' });
  }, []);

  return { status, begin, handleChange, flush, detach };
}
