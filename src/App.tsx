import { useState } from 'react';
import PerformanceReport from './PerformanceReport';
import UploadScreen from './UploadScreen';
import type { ReportSummaryData } from './types';
import type { ReportDraft } from './draftStorage';
import { clearDraft, loadDraft } from './draftStorage';

function App() {
  const [reportData, setReportData] = useState<ReportSummaryData | null>(null);
  const [startInEditMode, setStartInEditMode] = useState(false);
  // 前回の作業の一時保存（あればアップロード画面に「続きから再開」を出す）
  const [draft, setDraft] = useState<ReportDraft | null>(() => loadDraft());

  const handleLoad = (data: ReportSummaryData, editMode: boolean) => {
    setReportData(data);
    setStartInEditMode(editMode);
  };

  const handleResumeDraft = () => {
    if (!draft) return;
    handleLoad(draft.data, draft.isEditing);
  };

  const handleDiscardDraft = () => {
    if (!window.confirm('一時保存されている作業内容を破棄しますか？この操作は元に戻せません。')) return;
    clearDraft();
    setDraft(null);
  };

  const handleBackToUpload = () => {
    if (!window.confirm('アップロード画面に戻りますか？現在の表示内容と一時保存は破棄されます。')) return;
    clearDraft();
    setDraft(null);
    setReportData(null);
  };

  if (!reportData) {
    return (
      <UploadScreen
        onLoad={handleLoad}
        draft={draft}
        onResumeDraft={handleResumeDraft}
        onDiscardDraft={handleDiscardDraft}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 py-8 print:bg-white print:py-0">
      <PerformanceReport
        data={reportData}
        startInEditMode={startInEditMode}
        onBackToUpload={handleBackToUpload}
      />
    </div>
  );
}

export default App;
