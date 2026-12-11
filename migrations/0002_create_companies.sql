-- 企業（顧客）ごとの情報を保存するテーブル。
-- members は「要員の名簿」（名前・提案単価・支援費・営業開始日など、月をまたいで変わりにくい項目）を JSON で持つ。
-- 初期画面で企業を選ぶと、この名簿が並んだ状態から当月の数字だけを入力できる。
CREATE TABLE IF NOT EXISTS companies (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  provider_name TEXT NOT NULL DEFAULT '',
  members       TEXT NOT NULL DEFAULT '[]',
  created_at    TEXT NOT NULL,
  created_by    TEXT NOT NULL DEFAULT '',
  updated_at    TEXT NOT NULL,
  updated_by    TEXT NOT NULL DEFAULT ''
);

-- 各月のレポートがどの企業のものか
ALTER TABLE reports ADD COLUMN company_id TEXT;
CREATE INDEX IF NOT EXISTS idx_reports_company_id ON reports (company_id, updated_at DESC);
