import { useEffect, useState } from 'react';
import PerformanceReport from './PerformanceReport';
import StartScreen from './StartScreen';
import type { ReportSummaryData } from './types';
import type { ReportDraft } from './draftStorage';
import { clearDraft, loadDraft } from './draftStorage';
import type { SavedReport } from './reportsApi';
import { sampleReportData } from './sampleData';
import { useReportAutosave } from './useReportAutosave';

interface Session {
  /** 開き直すたびに変える（PerformanceReport を作り直し、前のレポートの編集状態を持ち越さないため） */
  key: number;
  data: ReportSummaryData;
  startInEditMode: boolean;
  /** サンプルは試し用なので保存しない */
  saveEnabled: boolean;
  /** 同じ企業の1つ前のレポート（前回比の表示用） */
  previous: { period: string; data: ReportSummaryData } | null;
}

const LAST_COMPANY_KEY = 'ssp-last-company-v1';

function loadLastCompany(): string | null {
  try {
    return window.localStorage.getItem(LAST_COMPANY_KEY);
  } catch {
    return null;
  }
}

function saveLastCompany(companyId: string | null) {
  try {
    if (companyId) window.localStorage.setItem(LAST_COMPANY_KEY, companyId);
    else window.localStorage.removeItem(LAST_COMPANY_KEY);
  } catch {
    // 覚えておけないだけで、動作には影響しない
  }
}

function App() {
  const [session, setSession] = useState<Session | null>(null);
  // 最後に選んでいた企業（一覧に戻ったとき・次に開いたときに選び直さなくて済むように）
  const [companyId, setCompanyId] = useState<string | null>(() => loadLastCompany());
  // サーバーに保存できていない作業の控え（あれば初期画面に「続きから再開」を出す）
  const [draft, setDraft] = useState<ReportDraft | null>(() => loadDraft());
  const autosave = useReportAutosave();
  const { begin, flush, handleChange, detach } = autosave;

  // タブを閉じる・別のタブに切り替えるときは、待たずにすぐ保存する
  useEffect(() => {
    if (!session) return;
    const onHide = () => {
      if (document.visibilityState === 'hidden') void flush({ keepalive: true });
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [session, flush]);

  const handleCompanyChange = (id: string | null) => {
    setCompanyId(id);
    saveLastCompany(id);
  };

  const handleOpenReport = (report: SavedReport, startInEditMode: boolean, previous: SavedReport | null) => {
    begin(report.id, report.updatedAt);
    setSession({
      key: Date.now(),
      data: report.data,
      startInEditMode,
      saveEnabled: true,
      previous: previous ? { period: previous.data.period, data: previous.data } : null,
    });
  };

  const handleOpenSample = () => {
    detach();
    setSession({ key: Date.now(), data: sampleReportData, startInEditMode: false, saveEnabled: false, previous: null });
  };

  const handleResumeDraft = () => {
    if (!draft) return;
    begin(draft.reportId ?? null, draft.baseUpdatedAt ?? null);
    setSession({ key: Date.now(), data: draft.data, startInEditMode: draft.isEditing, saveEnabled: true, previous: null });
    // 控えの内容をそのままサーバーへ保存し直す
    handleChange(draft.data, draft.isEditing);
    setDraft(null);
  };

  const handleDiscardDraft = () => {
    if (!window.confirm('保存されていない作業内容を破棄しますか？この操作は元に戻せません。')) return;
    clearDraft();
    setDraft(null);
  };

  const handleBack = async () => {
    if (session?.saveEnabled) {
      const allSaved = await flush();
      if (
        !allSaved &&
        !window.confirm(
          'まだ保存サーバーに保存できていない変更があります。\nこのブラウザには控えが残るので、最初の画面の「続きから再開」から戻れます。最初の画面に戻りますか？'
        )
      ) {
        return;
      }
    }
    setDraft(loadDraft());
    setSession(null);
  };

  if (!session) {
    return (
      <StartScreen
        initialCompanyId={companyId}
        onCompanyChange={handleCompanyChange}
        onOpenReport={handleOpenReport}
        onOpenSample={handleOpenSample}
        draft={draft}
        onResumeDraft={handleResumeDraft}
        onDiscardDraft={handleDiscardDraft}
      />
    );
  }

  return (
    <PerformanceReport
        key={session.key}
        data={session.data}
        startInEditMode={session.startInEditMode}
        onBackToUpload={() => void handleBack()}
        onDataChange={session.saveEnabled ? handleChange : undefined}
        onResetToSample={detach}
        saveStatus={session.saveEnabled ? autosave.status : undefined}
        previous={session.previous}
        isSample={!session.saveEnabled}
      />
  );
}

export default App;
