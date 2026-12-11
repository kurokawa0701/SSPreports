// FileImportPanel.tsx
// CSV/Excel ファイルから要員データを読み取る小さなパネル。
// 初期画面の入力欄に、読み取った内容を流し込むために使う（ファイルが無くても手入力できるので、補助的な入口）。
// Excelで月ごとにシートが分かれている場合は、いったんシート選択を挟む。

import { useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import type { CsvImportResult } from './csv';
import type { PreparedImport } from './fileImport';
import { ACCEPTED_FILE_EXTENSIONS, ACCEPTED_FILE_MIME_TYPES, prepareImport, readMembers } from './fileImport';

interface FileImportPanelProps {
  onImported: (result: CsvImportResult) => void;
}

const FileImportPanel: React.FC<FileImportPanelProps> = ({ onImported }) => {
  const [isDragOver, setIsDragOver] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [pendingSheets, setPendingSheets] = useState<Extract<PreparedImport, { kind: 'excel-multi' }> | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const finalizeResult = (result: CsvImportResult) => {
    if (result.members.length === 0) {
      setErrors(result.errors.length > 0 ? result.errors : ['要員データを読み取れませんでした。']);
      return;
    }
    setErrors(result.errors);
    onImported(result);
  };

  // 例外を握りつぶすと「ファイルを選んでも何も変わらない」状態になり原因が分からなくなるため、必ずエラー表示に変換する
  const processFile = async (file: File) => {
    setErrors([]);
    try {
      const prepared = await prepareImport(file);
      if (prepared.kind === 'excel-multi') {
        setPendingSheets(prepared);
        return;
      }
      finalizeResult(await readMembers(prepared));
    } catch (e) {
      setErrors([`ファイルの読み込み中にエラーが発生しました：${e instanceof Error ? e.message : String(e)}`]);
    }
  };

  const handleSelectSheet = async (sheetName: string) => {
    if (!pendingSheets) return;
    try {
      const result = await readMembers(pendingSheets, sheetName);
      setPendingSheets(null);
      finalizeResult(result);
    } catch (e) {
      setPendingSheets(null);
      setErrors([`シート「${sheetName}」の読み込み中にエラーが発生しました：${e instanceof Error ? e.message : String(e)}`]);
    }
  };

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void processFile(file);
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void processFile(file);
  };

  return (
    <div className="space-y-3">
      {pendingSheets ? (
        <div className="space-y-2">
          <p className="text-sm font-semibold text-slate-700">複数のシートが見つかりました。読み込むシートを選んでください。</p>
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {pendingSheets.sheetNames.map((name) => (
              <button
                key={name}
                type="button"
                onClick={() => void handleSelectSheet(name)}
                className="btn btn-outline w-full justify-start"
              >
                {name}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setPendingSheets(null)}
            className="btn btn-ghost btn-sm"
          >
            キャンセル
          </button>
        </div>
      ) : (
        <div
          onClick={() => fileInputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            setIsDragOver(false);
          }}
          onDrop={handleDrop}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          role="button"
          tabIndex={0}
          className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed p-6 transition-colors ${
            isDragOver ? 'border-brand-500 bg-brand-50' : 'border-line hover:border-brand-200 hover:bg-brand-50/40'
          }`}
        >
          <p className="text-sm font-bold">CSV/Excelファイルをここにドラッグ&ドロップ</p>
          <p className="text-xs text-slate-500">またはクリックして選択。読み取った内容が下の入力欄に入るので、確認してから作成できます。</p>
          <input
            ref={fileInputRef}
            type="file"
            accept={`${ACCEPTED_FILE_EXTENSIONS},${ACCEPTED_FILE_MIME_TYPES}`}
            className="hidden"
            onChange={handleChange}
          />
        </div>
      )}
      {errors.length > 0 && (
        <div className="space-y-1 rounded-md bg-red-50 p-3 text-xs text-red-800">
          <p className="font-semibold">読み込みで問題がありました：</p>
          {errors.map((err) => (
            <p key={err}>・{err}</p>
          ))}
        </div>
      )}
    </div>
  );
};

export default FileImportPanel;
