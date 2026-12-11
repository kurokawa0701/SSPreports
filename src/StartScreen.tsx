// StartScreen.tsx
// アプリの最初の画面。左に企業の一覧、右に選んだ企業の「当月の実績入力」と「過去のレポート」を置く。
//  1. 企業を選ぶ（または新しく追加する）
//  2. 前回入力した要員の名簿（名前・提案単価・支援費・営業開始日）が並ぶので、当月の数字だけを入力する
//  3. 「レポートを作成」で、企業の名簿とその月のレポートが保存され、レポート画面が開く
// CSV/Excelからの読み込みは補助的に残している。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import type { CsvImportResult } from './csv';
import type { MemberData, ReportSummaryData } from './types';
import FileImportPanel from './FileImportPanel';
import type { ReportDraft } from './draftStorage';
import { formatSavedAt } from './draftStorage';
import type { CompanyDetail, CompanySummary, RosterMember, SavedReport, SavedReportSummary } from './reportsApi';
import {
  createCompany,
  createReport,
  deleteCompany,
  deleteReport,
  getCompany,
  getReport,
  listCompanies,
  updateCompany,
} from './reportsApi';
import { parseReportPeriod } from './salesPeriod';
import { AppHeader, Icon } from './ui';

const NEW_COMPANY = '__new__';
const FORM_DRAFT_KEY = 'ssp-start-form-v1';

interface StartScreenProps {
  /** 前回選んでいた企業（レポート画面から戻ったときに選び直さなくて済むように） */
  initialCompanyId: string | null;
  onCompanyChange: (companyId: string | null) => void;
  /** 保存済み（または今作成した）レポートを開く。previous は同じ企業の1つ前のレポート（前回比の表示用） */
  onOpenReport: (report: SavedReport, startInEditMode: boolean, previous: SavedReport | null) => void;
  onOpenSample: () => void;
  /** 保存サーバーに保存できていないレポート画面の作業の控え */
  draft?: ReportDraft | null;
  onResumeDraft?: () => void;
  onDiscardDraft?: () => void;
}

interface FormState {
  period: string;
  providerName: string;
  members: MemberData[];
}

type LoadState<T> = { status: 'loading' } | { status: 'ok'; value: T } | { status: 'error'; message: string };

function newId(): string {
  return typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `m-${Date.now()}-${Math.random()}`;
}

function emptyMember(index: number): MemberData {
  return { id: newId(), name: `要員${index}`, proposals: 0, interviews: 0, offers: 0, unitPrice: 0, supportFee: 0 };
}

/** 企業の名簿から、当月入力用の行を作る（数字は0から） */
function membersFromRoster(roster: RosterMember[]): MemberData[] {
  if (roster.length === 0) return [emptyMember(1)];
  return roster.map((r) => ({
    id: r.id || newId(),
    name: r.name,
    proposals: 0,
    interviews: 0,
    offers: 0,
    unitPrice: 0,
    supportFee: r.supportFee ?? 0,
    proposalUnitPrice: r.proposalUnitPrice,
    salesStartDate: r.salesStartDate,
  }));
}

function toRoster(members: MemberData[]): RosterMember[] {
  return members.map((m) => ({
    id: m.id,
    name: m.name.trim(),
    proposalUnitPrice: m.proposalUnitPrice || undefined,
    supportFee: m.supportFee || undefined,
    salesStartDate: m.salesStartDate || undefined,
  }));
}

// ---- 対象月 ⇔ 期間の文字列 ----

/** "2026-12" → "2026.12.1 - 2026.12.31" */
function monthToPeriod(month: string): string {
  const [y, m] = month.split('-').map(Number);
  if (!y || !m) return '';
  const last = new Date(y, m, 0).getDate();
  return `${y}.${m}.1 - ${y}.${m}.${last}`;
}

function toMonthValue(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** 期間の文字列から対象月を推定する（月をまたぐ期間なら開始月） */
function periodToMonth(period: string): string {
  const { start } = parseReportPeriod(period);
  return start ? toMonthValue(start) : '';
}

/**
 * 新しく作るレポートの対象期間の初期値。
 * 前回のレポートの翌月（読み取れなければ先月）。レポートは月が終わってから作ることが多いため。
 */
function suggestPeriod(lastPeriod: string | null | undefined): string {
  const { end } = parseReportPeriod(lastPeriod ?? '');
  if (end) return monthToPeriod(toMonthValue(new Date(end.getFullYear(), end.getMonth() + 1, 1)));
  const now = new Date();
  return monthToPeriod(toMonthValue(new Date(now.getFullYear(), now.getMonth() - 1, 1)));
}

// ---- 入力途中の控え（企業ごと。このブラウザだけに残る） ----

interface FormDraft extends FormState {
  companyKey: string;
}

function loadFormDraft(companyKey: string): FormState | null {
  try {
    const raw = window.localStorage.getItem(FORM_DRAFT_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw) as FormDraft;
    if (d.companyKey !== companyKey || !Array.isArray(d.members)) return null;
    return { period: d.period ?? '', providerName: d.providerName ?? '', members: d.members };
  } catch {
    return null;
  }
}

function saveFormDraft(companyKey: string, form: FormState) {
  try {
    window.localStorage.setItem(FORM_DRAFT_KEY, JSON.stringify({ ...form, companyKey }));
  } catch {
    // 保存できない環境では控えを残さないだけ
  }
}

function clearFormDraft() {
  try {
    window.localStorage.removeItem(FORM_DRAFT_KEY);
  } catch {
    // 何もしない
  }
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** 入力の矛盾（面談が提案より多い、など）。行の下に小さく出し、作成時にも確認する */
function memberWarnings(m: MemberData): string[] {
  const w: string[] = [];
  if (m.interviews > m.proposals) w.push('面談が提案より多くなっています');
  if (m.offers > m.interviews) w.push('オファーが面談より多くなっています');
  if (m.offers > 0 && !m.unitPrice) w.push('オファー単価が未入力です（売上に計上されません）');
  return w;
}

// ---- 表の数値セル ----

const NUMBER_COLUMNS = ['proposals', 'interviews', 'offers', 'proposalUnitPrice', 'unitPrice', 'supportFee'] as const;
type NumberColumn = (typeof NUMBER_COLUMNS)[number];

/** 0 は空欄で表示し、入力しやすくする（空欄のままなら0として扱う） */
function NumberCell({
  value,
  onChange,
  label,
  placeholder = '0',
  row,
  col,
  onKeyDown,
}: {
  value: number | undefined;
  onChange: (v: number) => void;
  label: string;
  placeholder?: string;
  row: number;
  col: number;
  onKeyDown: (e: KeyboardEvent<HTMLInputElement>, row: number, col: number) => void;
}) {
  return (
    <input
      type="number"
      min={0}
      inputMode="numeric"
      aria-label={label}
      data-cell={`${row}-${col}`}
      className="field num h-9 px-2 text-right"
      value={value ? value : ''}
      placeholder={placeholder}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => onKeyDown(e, row, col)}
      onChange={(e) => {
        const n = Number(e.target.value);
        onChange(Number.isFinite(n) && n > 0 ? Math.round(n) : 0);
      }}
    />
  );
}

function Panel({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-white">
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-3 border-b border-line px-6 py-3">
        <h2 className="text-[15px] font-bold">{title}</h2>
        {action}
      </div>
      <div className="p-6">{children}</div>
    </section>
  );
}

const StartScreen: React.FC<StartScreenProps> = ({
  initialCompanyId,
  onCompanyChange,
  onOpenReport,
  onOpenSample,
  draft,
  onResumeDraft,
  onDiscardDraft,
}) => {
  const [companies, setCompanies] = useState<LoadState<CompanySummary[]>>({ status: 'loading' });
  const [selected, setSelected] = useState<string>(initialCompanyId ?? '');
  const [query, setQuery] = useState('');
  const [newCompanyName, setNewCompanyName] = useState('');
  const [detail, setDetail] = useState<LoadState<{ company: CompanyDetail; reports: SavedReportSummary[] }> | null>(null);
  const [form, setForm] = useState<FormState>({ period: '', providerName: '', members: [emptyMember(1)] });
  const [openDetails, setOpenDetails] = useState<Record<string, boolean>>({});
  const [showFileImport, setShowFileImport] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const tableRef = useRef<HTMLTableElement>(null);

  const refreshCompanies = useCallback(async () => {
    try {
      const list = await listCompanies();
      setCompanies({ status: 'ok', value: list });
      return list;
    } catch (e) {
      setCompanies({ status: 'error', message: errorMessage(e) });
      return null;
    }
  }, []);

  useEffect(() => {
    void refreshCompanies().then((list) => {
      if (!list) return;
      setSelected((current) => {
        // 前回選んでいた企業が、他の人に削除されていたら選び直してもらう
        if (current && current !== NEW_COMPANY && !list.some((c) => c.id === current)) return list.length === 0 ? NEW_COMPANY : '';
        // まだ1社も無いときは、すぐ入力を始められるように「新しい企業を追加」を開いておく
        if (!current && list.length === 0) return NEW_COMPANY;
        return current;
      });
    });
  }, [refreshCompanies]);

  // 企業を選んだら、その企業の名簿と過去のレポートを読み込み、入力欄を用意する
  const loadCompany = useCallback(async (companyId: string, resetForm = true) => {
    if (resetForm) setDetail({ status: 'loading' });
    try {
      const value = await getCompany(companyId);
      setDetail({ status: 'ok', value });
      if (!resetForm) return;
      const saved = loadFormDraft(companyId);
      setForm(
        saved ?? {
          period: suggestPeriod(value.reports[0]?.period),
          providerName: value.company.providerName,
          members: membersFromRoster(value.company.members),
        }
      );
    } catch (e) {
      setDetail({ status: 'error', message: errorMessage(e) });
    }
  }, []);

  useEffect(() => {
    setFormError(null);
    setOpenDetails({});
    setRenaming(null);
    setShowFileImport(false);
    if (!selected) {
      setDetail(null);
      return;
    }
    if (selected === NEW_COMPANY) {
      setDetail(null);
      setNewCompanyName('');
      setForm(loadFormDraft(NEW_COMPANY) ?? { period: suggestPeriod(null), providerName: '', members: [emptyMember(1)] });
      return;
    }
    void loadCompany(selected);
  }, [selected, loadCompany]);

  const selectCompany = (value: string) => {
    setSelected(value);
    onCompanyChange(value && value !== NEW_COMPANY ? value : null);
  };

  const updateForm = (patch: Partial<FormState>) => {
    setForm((prev) => {
      const next = { ...prev, ...patch };
      if (selected) saveFormDraft(selected, next);
      return next;
    });
  };

  const updateMember = (id: string, patch: Partial<MemberData>) =>
    updateForm({ members: form.members.map((m) => (m.id === id ? { ...m, ...patch } : m)) });
  const addMember = () => {
    updateForm({ members: [...form.members, emptyMember(form.members.length + 1)] });
    // 追加した行の名前欄にすぐ入力できるようにする
    requestAnimationFrame(() => {
      const inputs = tableRef.current?.querySelectorAll<HTMLInputElement>('input[data-name]');
      inputs?.[inputs.length - 1]?.select();
    });
  };
  const removeMember = (id: string) => {
    const m = form.members.find((x) => x.id === id);
    if (!window.confirm(`「${m?.name || 'この要員'}」を入力欄から外しますか？\n（レポートを作成すると、次回からこの企業の名簿にも表示されなくなります）`)) return;
    updateForm({ members: form.members.filter((x) => x.id !== id) });
  };

  // Enter / ↑↓ で上下の行の同じ列へ移動する（表計算ソフトと同じ感覚で入力できるように）
  const handleCellKey = (e: KeyboardEvent<HTMLInputElement>, row: number, col: number) => {
    let target = row;
    if (e.key === 'Enter' || e.key === 'ArrowDown') target = row + 1;
    else if (e.key === 'ArrowUp') target = row - 1;
    else return;
    e.preventDefault();
    const next = tableRef.current?.querySelector<HTMLInputElement>(`input[data-cell="${target}-${col}"]`);
    next?.focus();
  };

  const handleImported = (result: CsvImportResult) => {
    if (selected === NEW_COMPANY && !newCompanyName.trim() && result.clientName) {
      setNewCompanyName(result.clientName.replace(/\s*(様|御中)$/, ''));
    }
    updateForm({ period: result.period ?? form.period, members: result.members });
    setShowFileImport(false);
  };

  const company = detail?.status === 'ok' ? detail.value.company : null;
  const reports = useMemo(() => (detail?.status === 'ok' ? detail.value.reports : []), [detail]);
  // 前回比の基準にするため、作成日の新しい順にも並べておく
  const reportsByCreated = useMemo(() => [...reports].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [reports]);
  const companyName = selected === NEW_COMPANY ? newCompanyName.trim() : (company?.name ?? '');
  const formReady = selected === NEW_COMPANY || (selected !== '' && detail?.status === 'ok');

  const totals = useMemo(
    () =>
      form.members.reduce(
        (t, m) => ({
          proposals: t.proposals + m.proposals,
          interviews: t.interviews + m.interviews,
          offers: t.offers + m.offers,
          revenue: t.revenue + (m.offers > 0 ? m.unitPrice : 0),
          supportFee: t.supportFee + m.supportFee,
        }),
        { proposals: 0, interviews: 0, offers: 0, revenue: 0, supportFee: 0 }
      ),
    [form.members]
  );

  const loadPrevious = async (before: SavedReportSummary | null): Promise<SavedReport | null> => {
    if (!before) return null;
    try {
      return await getReport(before.id);
    } catch {
      return null; // 前回比が出ないだけなので、開くこと自体は止めない
    }
  };

  const handleCreate = async () => {
    setFormError(null);
    if (!companyName) {
      setFormError('企業名を入力してください。');
      return;
    }
    const members = form.members.filter((m) => m.name.trim());
    if (members.length === 0) {
      setFormError('要員を1名以上入力してください（名前が空の行は保存されません）。');
      return;
    }
    const warned = members.filter((m) => memberWarnings(m).length > 0);
    if (warned.length > 0 && !window.confirm(`${warned.map((m) => m.name).join('、')} の入力に確認が必要な点があります。このまま作成しますか？`)) {
      return;
    }
    if (!form.period.trim() && !window.confirm('対象期間が空欄です。このまま作成しますか？')) return;
    const samePeriod = reports.find((r) => r.period.trim() && r.period.trim() === form.period.trim());
    if (samePeriod && !window.confirm(`「${form.period.trim()}」のレポートはすでにあります。もう1件新しく作成しますか？\n（既存のレポートを直す場合は、下の一覧から「開く」を押してください）`)) {
      return;
    }

    setBusy('レポートを作成しています…');
    try {
      const roster = toRoster(members);
      const providerName = form.providerName.trim();
      const saved =
        selected === NEW_COMPANY
          ? await createCompany({ name: companyName, providerName, members: roster })
          : await updateCompany(selected, { name: companyName, providerName, members: roster });

      const data: ReportSummaryData = {
        clientName: saved.name,
        period: form.period.trim(),
        headline: '',
        providerName: providerName || undefined,
        members: members.map((m) => ({ ...m, name: m.name.trim() })),
      };
      const previous = await loadPrevious(reportsByCreated[0] ?? null);
      const created = await createReport(data, { companyId: saved.id });
      clearFormDraft();
      onCompanyChange(saved.id);
      onOpenReport({ ...created, data }, false, previous);
    } catch (e) {
      setFormError(`作成できませんでした：${errorMessage(e)}`);
      void refreshCompanies();
    } finally {
      setBusy(null);
    }
  };

  const handleOpen = async (r: SavedReportSummary) => {
    setBusy('レポートを開いています…');
    try {
      const before = reportsByCreated.find((x) => x.createdAt < r.createdAt) ?? null;
      const [report, previous] = await Promise.all([getReport(r.id), loadPrevious(before)]);
      onOpenReport(report, false, previous);
    } catch (e) {
      window.alert(`レポートを開けませんでした。\n${errorMessage(e)}`);
      if (selected && selected !== NEW_COMPANY) void loadCompany(selected, false);
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteReport = async (r: SavedReportSummary) => {
    if (!window.confirm(`「${r.period || '期間未設定'}」のレポートを削除しますか？\nチーム全員の一覧から消え、元に戻せません。`)) return;
    try {
      await deleteReport(r.id);
    } catch (e) {
      window.alert(`削除できませんでした。\n${errorMessage(e)}`);
    }
    if (selected && selected !== NEW_COMPANY) void loadCompany(selected, false);
    void refreshCompanies();
  };

  const handleRename = async () => {
    if (!company || renaming === null) return;
    const name = renaming.trim();
    if (!name || name === company.name) {
      setRenaming(null);
      return;
    }
    try {
      await updateCompany(company.id, { name, providerName: company.providerName, members: company.members });
      setRenaming(null);
      void loadCompany(company.id, false);
      void refreshCompanies();
    } catch (e) {
      window.alert(`名前を変更できませんでした。\n${errorMessage(e)}`);
    }
  };

  const handleDeleteCompany = async () => {
    if (!company) return;
    if (!window.confirm(`「${company.name}」を削除しますか？\nこの企業の要員の名簿と、レポート${reports.length}件がすべて削除され、元に戻せません。`)) return;
    try {
      await deleteCompany(company.id);
      clearFormDraft();
      selectCompany('');
      void refreshCompanies();
    } catch (e) {
      window.alert(`削除できませんでした。\n${errorMessage(e)}`);
    }
  };

  const companyList = companies.status === 'ok' ? companies.value : [];
  const filtered = query.trim()
    ? companyList.filter((c) => c.name.toLowerCase().includes(query.trim().toLowerCase()))
    : companyList;

  return (
    <div className="min-h-screen">
      <AppHeader>
        {busy && (
          <span className="flex items-center gap-2 text-xs font-semibold text-ink-soft">
            <span className="h-3 w-3 animate-spin rounded-full border-2 border-brand-500 border-t-transparent" />
            {busy}
          </span>
        )}
        <button type="button" onClick={onOpenSample} className="btn btn-ghost btn-sm">
          サンプルレポートを見る
        </button>
      </AppHeader>

      <div className="mx-auto grid max-w-[1440px] gap-6 px-5 py-6 lg:grid-cols-[236px_minmax(0,1fr)] xl:grid-cols-[272px_minmax(0,1fr)]">
        {/* 企業の一覧 */}
        <aside className="lg:sticky lg:top-20 lg:self-start">
          <div className="rounded-xl border border-line bg-white">
            <div className="flex items-center justify-between px-4 pt-4">
              <p className="text-xs font-bold text-slate-500">
                企業 <span className="num">{companyList.length}</span>
              </p>
              <button
                type="button"
                onClick={() => selectCompany(NEW_COMPANY)}
                disabled={Boolean(busy)}
                className="btn btn-ghost btn-sm -mr-2 text-brand-700"
              >
                <Icon name="plus" size={14} />
                追加
              </button>
            </div>
            {companyList.length > 5 && (
              <div className="relative px-3 pt-2">
                <Icon name="search" size={14} className="pointer-events-none absolute left-6 top-1/2 mt-1 -translate-y-1/2 text-slate-400" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="企業名で絞り込み"
                  aria-label="企業名で絞り込み"
                  className="field h-8 pl-8 text-[13px]"
                />
              </div>
            )}
            <nav className="max-h-[calc(100vh-14rem)] overflow-y-auto p-2" aria-label="企業">
              {companies.status === 'loading' && <p className="px-2 py-6 text-center text-xs text-slate-400">読み込み中…</p>}
              {companies.status === 'error' && (
                <div className="space-y-2 rounded-md bg-red-50 p-3 text-xs text-red-800">
                  <p>企業の一覧を読み込めませんでした。</p>
                  <p className="text-red-700/80">{companies.message}</p>
                  <button type="button" onClick={() => void refreshCompanies()} className="font-bold underline">
                    もう一度読み込む
                  </button>
                </div>
              )}
              {selected === NEW_COMPANY && (
                <div className="mb-1 flex items-center gap-2 rounded-md bg-brand-50 px-3 py-2.5 text-[13px] font-bold text-brand-800">
                  <Icon name="plus" size={14} />
                  新しい企業
                </div>
              )}
              {filtered.map((c) => {
                const active = c.id === selected;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => selectCompany(c.id)}
                    disabled={Boolean(busy)}
                    aria-current={active ? 'page' : undefined}
                    className={`block w-full rounded-md px-3 py-2.5 text-left transition-colors ${
                      active ? 'bg-ink text-white' : 'hover:bg-slate-50'
                    }`}
                  >
                    <span className="block truncate text-[13px] font-bold">{c.name}</span>
                    <span className={`mt-0.5 block truncate text-[11px] ${active ? 'text-white/70' : 'text-slate-500'}`}>
                      {c.reportCount > 0 ? (
                        <>
                          <span className="num">{c.reportCount}</span>件 ・ 最新 {c.lastPeriod || '期間未設定'}
                        </>
                      ) : (
                        'レポートなし'
                      )}
                    </span>
                  </button>
                );
              })}
              {companies.status === 'ok' && companyList.length > 0 && filtered.length === 0 && (
                <p className="px-2 py-4 text-center text-xs text-slate-400">「{query}」に一致する企業はありません</p>
              )}
            </nav>
          </div>
        </aside>

        <main className="min-w-0 space-y-6">
          {draft && (
            <div className="flex flex-wrap items-center gap-4 rounded-xl border border-amber-300 bg-amber-50 px-5 py-4">
              <Icon name="alert" size={20} className="text-amber-600" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold text-amber-900">保存されていない作業があります</p>
                <p className="mt-0.5 text-xs text-amber-800">
                  {(draft.data.clientName ?? '').trim() || '顧客名未設定'}
                  {(draft.data.period ?? '').trim() && `（${(draft.data.period ?? '').trim()}）`}・要員{draft.data.members.length}名
                  {formatSavedAt(draft.savedAt) && `・${formatSavedAt(draft.savedAt)} 時点`}
                  。通信が切れた・画面が閉じたなどで保存できなかった内容で、このブラウザにだけ残っています。
                </p>
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={onDiscardDraft} disabled={Boolean(busy)} className="btn btn-ghost btn-sm">
                  破棄する
                </button>
                <button type="button" onClick={onResumeDraft} disabled={Boolean(busy)} className="btn btn-primary btn-sm">
                  続きから再開して保存
                </button>
              </div>
            </div>
          )}

          {/* 企業の見出し */}
          {selected === NEW_COMPANY && (
            <div>
              <p className="label">新しい企業を登録</p>
              <input
                aria-label="新しい企業名"
                value={newCompanyName}
                onChange={(e) => setNewCompanyName(e.target.value)}
                placeholder="企業名を入力（例：DXインキュベーション株式会社）"
                className="mt-2 w-full border-b-2 border-line bg-transparent pb-2 text-2xl font-bold outline-none placeholder:text-slate-300 focus:border-brand-500"
                autoFocus
              />
            </div>
          )}
          {company && (
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="min-w-0">
                <p className="label">企業</p>
                {renaming !== null ? (
                  <form
                    className="mt-1.5 flex items-center gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleRename();
                    }}
                  >
                    <input
                      value={renaming}
                      onChange={(e) => setRenaming(e.target.value)}
                      aria-label="企業名"
                      className="field h-10 w-80 text-lg font-bold"
                      autoFocus
                    />
                    <button type="submit" className="btn btn-primary btn-sm">
                      保存
                    </button>
                    <button type="button" onClick={() => setRenaming(null)} className="btn btn-ghost btn-sm">
                      やめる
                    </button>
                  </form>
                ) : (
                  <h1 className="mt-1 truncate text-2xl font-bold">{company.name}</h1>
                )}
                <p className="mt-1 text-xs text-slate-500">
                  要員 <span className="num">{company.members.length}</span>名 ・ レポート <span className="num">{reports.length}</span>件
                  {company.updatedAt && ` ・ 最終更新 ${formatSavedAt(company.updatedAt)}`}
                </p>
              </div>
              {renaming === null && (
                <div className="flex gap-1">
                  <button type="button" onClick={() => setRenaming(company.name)} className="btn btn-ghost btn-sm">
                    <Icon name="edit" size={14} />
                    名前を変更
                  </button>
                  <button type="button" onClick={() => void handleDeleteCompany()} className="btn btn-danger-ghost btn-sm">
                    <Icon name="trash" size={14} />
                    削除
                  </button>
                </div>
              )}
            </div>
          )}
          {detail?.status === 'loading' && <div className="h-40 animate-pulse rounded-xl bg-white" />}
          {detail?.status === 'error' && (
            <p className="rounded-xl bg-red-50 p-4 text-sm text-red-800">企業の情報を読み込めませんでした：{detail.message}</p>
          )}

          {/* 企業を選ぶ前 */}
          {!selected && companies.status !== 'loading' && (
            <div className="flex flex-col items-center rounded-xl border border-dashed border-slate-300 bg-white px-6 py-20 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                <Icon name="building" size={24} />
              </span>
              <p className="mt-4 text-base font-bold">企業を選んでください</p>
              <p className="mt-1 text-sm text-slate-500">左の一覧から企業を選ぶと、前回の要員が入った状態で当月の実績を入力できます。</p>
              <button type="button" onClick={() => selectCompany(NEW_COMPANY)} className="btn btn-primary mt-6">
                <Icon name="plus" size={14} />
                新しい企業を追加
              </button>
            </div>
          )}

          {/* 当月の実績を入力 */}
          {formReady && (
            <Panel
              title="当月の実績を入力"
              action={
                <button type="button" onClick={() => setShowFileImport((v) => !v)} className="btn btn-outline btn-sm">
                  <Icon name={showFileImport ? 'x' : 'upload'} size={14} />
                  {showFileImport ? '閉じる' : 'CSV/Excelから読み込む'}
                </button>
              }
            >
              {showFileImport && (
                <div className="mb-6">
                  <FileImportPanel onImported={handleImported} />
                </div>
              )}

              <div className="grid gap-4 md:grid-cols-[168px_minmax(0,1fr)_minmax(0,1fr)]">
                <label className="block">
                  <span className="label">対象月</span>
                  <input
                    type="month"
                    className="field mt-1.5"
                    value={periodToMonth(form.period)}
                    onChange={(e) => e.target.value && updateForm({ period: monthToPeriod(e.target.value) })}
                  />
                </label>
                <label className="block">
                  <span className="label">対象期間（レポートに表示）</span>
                  <input
                    value={form.period}
                    onChange={(e) => updateForm({ period: e.target.value })}
                    placeholder="例）2026.12.1 - 2026.12.31"
                    className="field mt-1.5"
                  />
                </label>
                <label className="block">
                  <span className="label">作成会社名（表紙に表示・任意）</span>
                  <input
                    value={form.providerName}
                    onChange={(e) => updateForm({ providerName: e.target.value })}
                    placeholder="例）ネイバーズ株式会社"
                    className="field mt-1.5"
                  />
                </label>
              </div>

              <div className="-mx-6 mt-6 overflow-x-auto border-y border-line">
                <table ref={tableRef} className="w-full min-w-[900px] text-sm">
                  <thead>
                    <tr className="bg-slate-50 text-left text-[11px] font-bold text-slate-500">
                      <th className="w-10 py-2.5 pl-6 font-bold">#</th>
                      <th className="py-2.5 pr-2">要員名</th>
                      <th className="w-[76px] px-1 py-2.5 text-right">提案</th>
                      <th className="w-[76px] px-1 py-2.5 text-right">面談</th>
                      <th className="w-[76px] px-1 py-2.5 text-right">オファー</th>
                      <th className="w-[116px] px-1 py-2.5 text-right">提案単価</th>
                      <th className="w-[116px] px-1 py-2.5 text-right">オファー単価</th>
                      <th className="w-[104px] px-1 py-2.5 text-right">支援費</th>
                      <th className="w-[112px] py-2.5 pr-6" />
                    </tr>
                  </thead>
                  <tbody>
                    {form.members.map((m, row) => {
                      const detailsOpen = openDetails[m.id] ?? false;
                      const hasDetails = Boolean(m.salesStartDate || m.salesEndDate || m.closeReason || m.proposalReason);
                      const warnings = memberWarnings(m);
                      const cell = (col: NumberColumn, label: string, placeholder?: string) => (
                        <NumberCell
                          label={`${m.name || '要員'}の${label}`}
                          value={m[col]}
                          placeholder={placeholder}
                          row={row}
                          col={NUMBER_COLUMNS.indexOf(col)}
                          onKeyDown={handleCellKey}
                          onChange={(v) =>
                            updateMember(m.id, col === 'proposalUnitPrice' ? { proposalUnitPrice: v || undefined } : { [col]: v })
                          }
                        />
                      );
                      return (
                        <FragmentRows key={m.id}>
                          <tr className={`align-middle ${warnings.length || detailsOpen ? '' : 'border-b border-line'}`}>
                            <td className="num py-2 pl-6 text-xs text-slate-400">{row + 1}</td>
                            <td className="py-2 pr-2">
                              <input
                                aria-label="要員名"
                                data-name
                                value={m.name}
                                onChange={(e) => updateMember(m.id, { name: e.target.value })}
                                className="field h-9 font-semibold"
                              />
                            </td>
                            <td className="px-1 py-2">{cell('proposals', '提案')}</td>
                            <td className="px-1 py-2">{cell('interviews', '面談')}</td>
                            <td className="px-1 py-2">{cell('offers', 'オファー')}</td>
                            <td className="px-1 py-2">{cell('proposalUnitPrice', '提案単価', '任意')}</td>
                            <td className="px-1 py-2">{cell('unitPrice', 'オファー単価', m.offers > 0 ? '入力' : '—')}</td>
                            <td className="px-1 py-2">{cell('supportFee', '支援費')}</td>
                            <td className="whitespace-nowrap py-2 pr-6 text-right">
                              <button
                                type="button"
                                onClick={() => setOpenDetails((prev) => ({ ...prev, [m.id]: !detailsOpen }))}
                                aria-expanded={detailsOpen}
                                className={`btn btn-ghost btn-sm ${hasDetails ? 'text-brand-700' : ''}`}
                              >
                                詳細
                                <Icon name="chevronDown" size={12} className={detailsOpen ? 'rotate-180' : ''} />
                              </button>
                              <button
                                type="button"
                                onClick={() => removeMember(m.id)}
                                aria-label={`${m.name}を外す`}
                                className="btn btn-ghost btn-sm px-2 text-slate-400 hover:text-red-700"
                              >
                                <Icon name="x" size={14} />
                              </button>
                            </td>
                          </tr>
                          {warnings.length > 0 && (
                            <tr className={detailsOpen ? '' : 'border-b border-line'}>
                              <td />
                              <td colSpan={8} className="pb-2.5 pr-6">
                                <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-800">
                                  <Icon name="alert" size={13} />
                                  {warnings.join(' ／ ')}
                                </p>
                              </td>
                            </tr>
                          )}
                          {detailsOpen && (
                            <tr className="border-b border-line bg-slate-50/70">
                              <td />
                              <td colSpan={8} className="py-4 pr-6">
                                <div className="grid gap-4 md:grid-cols-4">
                                  <label className="block">
                                    <span className="label">営業開始日</span>
                                    <input
                                      type="date"
                                      value={m.salesStartDate ?? ''}
                                      onChange={(e) => updateMember(m.id, { salesStartDate: e.target.value || undefined })}
                                      className="field mt-1.5"
                                    />
                                  </label>
                                  <label className="block">
                                    <span className="label">営業終了日（空欄なら期間末まで）</span>
                                    <input
                                      type="date"
                                      value={m.salesEndDate ?? ''}
                                      onChange={(e) => updateMember(m.id, { salesEndDate: e.target.value || undefined })}
                                      className="field mt-1.5"
                                    />
                                  </label>
                                  <label className="block">
                                    <span className="label">営業終了理由</span>
                                    <input
                                      value={m.closeReason ?? ''}
                                      onChange={(e) => updateMember(m.id, { closeReason: e.target.value || undefined })}
                                      placeholder="任意（例：オファー確定の為）"
                                      className="field mt-1.5"
                                    />
                                  </label>
                                  <label className="block">
                                    <span className="label">提案が伸びない要因</span>
                                    <input
                                      value={m.proposalReason ?? ''}
                                      onChange={(e) => updateMember(m.id, { proposalReason: e.target.value || undefined })}
                                      placeholder="任意（例：想定単価に合う案件が少ない）"
                                      className="field mt-1.5"
                                    />
                                  </label>
                                </div>
                              </td>
                            </tr>
                          )}
                        </FragmentRows>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-50 text-[13px] font-bold">
                      <td />
                      <td className="py-2.5 pr-2">
                        <button type="button" onClick={addMember} className="btn btn-ghost btn-sm -ml-2.5 text-brand-700">
                          <Icon name="plus" size={14} />
                          要員を追加
                        </button>
                      </td>
                      <td className="num px-3 py-2.5 text-right">{totals.proposals}</td>
                      <td className="num px-3 py-2.5 text-right">{totals.interviews}</td>
                      <td className="num px-3 py-2.5 text-right">{totals.offers}</td>
                      <td />
                      <td className="num px-3 py-2.5 text-right">¥{totals.revenue.toLocaleString('ja-JP')}</td>
                      <td className="num px-3 py-2.5 text-right">¥{totals.supportFee.toLocaleString('ja-JP')}</td>
                      <td className="py-2.5 pr-6 text-right text-[11px] font-semibold text-slate-500">合計</td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
                <p className="max-w-xl text-xs leading-relaxed text-slate-500">
                  Enter または ↑↓ で上下の行へ移動できます。要員の名前・提案単価・支援費・営業開始日は企業ごとに保存され、次回は入った状態で始まります。
                  コメントや今後の対策は、作成後に自動で作られ、レポート画面で編集できます。
                </p>
                <button type="button" onClick={() => void handleCreate()} disabled={Boolean(busy)} className="btn btn-accent h-11 px-6 text-sm">
                  レポートを作成
                </button>
              </div>
              {formError && <p className="mt-4 rounded-md bg-red-50 px-4 py-3 text-sm text-red-800">{formError}</p>}
            </Panel>
          )}

          {/* 過去のレポート */}
          {company && (
            <Panel title="過去のレポート">
              {reports.length === 0 ? (
                <p className="text-sm text-slate-500">まだレポートはありません。上の入力欄から作成すると、ここに月ごとに並びます。</p>
              ) : (
                <ul className="-my-3 divide-y divide-line">
                  {reports.map((r) => (
                    <li key={r.id} className="flex flex-wrap items-center gap-4 py-3">
                      <span className="flex h-9 w-9 items-center justify-center rounded-md bg-slate-100 text-slate-500">
                        <Icon name="file" size={18} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="num truncate text-sm font-bold">{r.period.trim() || '期間未設定'}</p>
                        <p className="text-xs text-slate-500">
                          {formatSavedAt(r.updatedAt)} 更新{r.updatedBy && ` ・ ${r.updatedBy.split('@')[0]}`}
                        </p>
                      </div>
                      <button type="button" onClick={() => void handleDeleteReport(r)} disabled={Boolean(busy)} className="btn btn-ghost btn-sm text-slate-400 hover:text-red-700">
                        削除
                      </button>
                      <button type="button" onClick={() => void handleOpen(r)} disabled={Boolean(busy)} className="btn btn-outline btn-sm">
                        開く
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          )}
        </main>
      </div>
    </div>
  );
};

/** tbody の中で、1要員分の複数行（数字・注意・詳細）をまとめるための入れ物 */
function FragmentRows({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

export default StartScreen;
