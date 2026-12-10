-- レポートを企業・期間ごとに保存するテーブル。
-- レポート本体（ReportSummaryData）は JSON 文字列で丸ごと data 列に入れる。
-- 一覧表示に使う顧客名・期間だけは、JSON を開かずに並べられるよう別の列にも持つ。
CREATE TABLE IF NOT EXISTS reports (
  id          TEXT PRIMARY KEY,
  client_name TEXT NOT NULL DEFAULT '',
  period      TEXT NOT NULL DEFAULT '',
  data        TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  created_by  TEXT NOT NULL DEFAULT '',
  updated_at  TEXT NOT NULL,
  updated_by  TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_reports_updated_at ON reports (updated_at DESC);
