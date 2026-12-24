# 系統架構與資料流程

> 最後更新：2026-07-13

## 系統架構圖

由上而下分為四層：資料來源 → 排程管線 → 資料庫 → 應用層。
三條資料線各自獨立運作，互不影響。

```mermaid
flowchart TB
    subgraph sources["外部資料來源"]
        LVR["內政部實價登錄<br/>lvr.land.moi.gov.tw"]
        TNH["公會開放資料<br/>tnh.org.tw（建照・使照・餘屋）"]
        CSV["住宅價格指數<br/>官方 CSV（10108–11503）"]
    end

    subgraph pipeline["排程管線"]
        S1["GitHub Actions：scraper.yml<br/>每月 1・11・21 日"]
        S2["GitHub Actions：tnh-opendata.yml<br/>每月 3 日"]
        S3["scripts/import_housing_price_index.py<br/>本機一次性匯入（已完成）"]
    end

    subgraph db["Supabase PostgreSQL"]
        T1[("transactions<br/>實價登錄 15.7 萬筆")]
        T2[("building_locations<br/>presale_projects")]
        T3[("supply_permits<br/>unsold_new_houses")]
        T4[("housing_price_index")]
        T5[("scrape_logs")]
    end

    subgraph app["Next.js 16（Vercel 部署）"]
        LIB["lib 層：filters + queries/*<br/>unstable_cache 1 小時快取<br/>（排程寫完打 /api/revalidate 立即失效）"]
        API["API Routes<br/>charts・map・analysis・case-detail<br/>meta・price-index・supply・chat"]
        PAGES["頁面<br/>數據看板・數據分析・價格指數<br/>市場供給・AI 問答"]
    end

    GEMINI["Google Gemini 3.5 Flash-Lite<br/>AI 問答 text-to-SQL"]

    LVR --> S1
    TNH --> S2
    CSV --> S3
    S1 --> T1
    S1 --> T2
    S1 --> T5
    S2 --> T3
    S3 --> T4
    db -- "execute_query RPC（僅允許 SELECT）" --> LIB
    LIB --> API
    API --> PAGES
    API <--> GEMINI
```

### 架構說明

| 層級 | 說明 |
|------|------|
| 資料來源 | 實價登錄（成屋＋預售屋）每 10 天更新一批；公會開放資料含建照/使照（月）與新建餘屋（季）；價格指數為官方研究報告靜態資料（基期 110 年 1 月 = 100） |
| 排程管線 | 兩條 GitHub Actions 排程獨立執行，皆透過 `SUPABASE_SERVICE_ROLE_KEY`（repo secret）寫入；所有寫入採 upsert 去重，重複執行不會產生重複資料 |
| 資料庫 | 應用層只透過 `execute_query` RPC 查詢（僅允許 SELECT，只開放給 service role）；AI 問答由 LLM 產生的 SQL 改走 `chat_query`（以唯讀 `chat_reader` 身分執行、只能讀 transactions 與統計 view、8 秒逾時）；DDL 一律手動在 Supabase SQL Editor 執行，migration 檔存放於 `supabase/migrations/` |
| 應用層 | 查詢邏輯集中在 `src/lib/queries/`（依領域分檔），篩選條件解析共用 `src/lib/filters.ts`；查詢結果以 SQL 字串為 key 快取 1 小時，標籤 `transactions`；排程寫完資料後由 `scripts/revalidate_cache.py` 呼叫 `/api/revalidate`（`revalidateTag(…, { expire: 0 })`）立即失效，1 小時只是保底 |
| 部署 | GitHub push 至 main 即觸發 Vercel 自動部署 |

---

## 實價登錄月度更新流程圖

對應 `scripts/fetch_latest.py`，由 `.github/workflows/scraper.yml` 於每月 1、11、21 日觸發
（台灣時間約 09:00，GitHub 免費排程可能延遲數小時）。

```mermaid
flowchart TB
    START(["GitHub Actions 排程觸發<br/>每月 1・11・21 日"]) --> STEP1["1/3 嘗試季批次<br/>季末整批資料（如 115S2）"]
    STEP1 --> Q1{"季檔已發布？"}
    Q1 -- "是" --> W1["寫入 transactions<br/>（upsert 去重）"]
    Q1 -- "否，跳過" --> STEP2
    W1 --> STEP2["2/3 比對批次清單<br/>官方可用批次 vs 已入庫批次"]
    STEP2 --> Q2{"有缺漏批次？"}
    Q2 -- "是" --> W2["逐批下載並寫入（補缺）<br/>失敗的排程下次自動補齊"]
    Q2 -- "否" --> STEP3
    W2 --> STEP3["3/3 下載本期<br/>最新 10 天 → 寫入 transactions"]
    STEP3 --> STEP4["4/4 備查建案<br/>戶數・建照・起造人 → presale_projects、companies"]
    STEP4 --> LOG["寫入 scrape_logs 執行紀錄"]
    LOG --> STEP5["5/5 補齊新地址座標<br/>fetch_locations_v2.py（增量）"]
    STEP5 --> STEP6["6/8 公司補資料<br/>稅籍登記 → 統編・資本額・設立日期"]
    STEP6 --> STEP7["7/8 重算在售建案<br/>build_sales_projects.py → sales_projects"]
    STEP7 --> STEP8["8/8 清網站快取<br/>revalidate_cache.py → /api/revalidate"]
    STEP8 --> DONE(["完成<br/>網站下一次請求即反映新資料"])
```

### 流程說明

- **補缺機制是整條流程的保險絲**：每次執行都會比對「官方可用批次」與「資料庫已有批次」，
  自動補抓缺漏。即使某次排程整個失敗，下次執行會自動補齊，資料不會永久遺失。
  （實例：2026-06-11 因金鑰輪替遺漏 GitHub secret 導致寫入全數失敗，修復後重跑自動補回 3,832 筆。）
- **實價登錄有登記時滯**：成交後 30 天內申報＋政府處理時間，因此「今天下載」拿到的多是
  數週前成交的案件，資料庫最新交易日落後當下日期屬正常現象。
- **金鑰輪替注意**：`SUPABASE_SERVICE_ROLE_KEY` 必須同步更新三處——本機 `.env.local`、
  Vercel 環境變數、GitHub repo secrets。漏更新 GitHub secret 時 workflow 仍顯示成功
  （寫入錯誤不會讓 job fail），需查 log 中的「寫入」字樣確認。
  例外：GitHub 與 Vercel 的金鑰不一致時，最後的清快取步驟會回 401 並讓 job 變紅，可當作漏同步的警示。
- **建設公司（`companies`、`project_companies`）**：`fetch_buildcase.py` 把備查 CSV 的起造人正規化成法人名稱
  （去除代表人姓名、自然人只記 `builder_individual`、不存姓名），並建 `project_permits`（建照號）與
  `project_name_map`（交易表建案名寫法 → 備查建案名，處理全形半形、標點、中文期數）。
  `enrich_companies_tax.py` 用財政部稅籍登記補統編、資本額、設立日期與營業地址（`tax_address`、
  同址營業人數 `tax_address_density`；失敗不影響更新）。
- **營造廠（承造人，`permit_archive`、`permit_archive_companies`）**：唯一可自動取得的來源是臺南市工務局
  「施工建案明細表」，政府資料開放平台已下架，改由網頁時光機（Wayback Machine）保存的 105–112 年開工舊檔
  一次性建檔，**不進月度排程**（113 年後沒有來源，不人工補登）：
  1. `build_permit_archive.py`：下載 16 份舊檔 → 解析起造人／承造人（`builder_utils.parse_contractor`，
     「自辦／免承造」記為 `contractor_self`）→ `data/tainan_permit_archive.csv`（28,830 張建照）。
  2. `import_permit_archive.py`：寫入 `permit_archive`（建照）與 `permit_archive_companies`（建照↔公司），
     依「同起造人、同承造人、同行政區、發照日相隔 ≤30 天」分批（`batch_key`＝該批第一張建照號）；
     能用建照號對到預售建案的，承造人另寫入 `project_companies`（`source='tainan_permit_archive'`）。
- **品牌歸併（`brands`、`company_brands`）**：`build_brands.py` 把「稅籍營業地址相同（正規化到門牌，
  去樓層）＋名稱像建商＋名稱首字相同」的建設公司 union-find 成一組；同址營業人超過 6 家視為商務中心、
  事務所共用地址，不歸併。結果標 `status='auto'`，人工改成 `confirmed`／`rejected`（或 `method='manual'`）
  後重跑不會被覆蓋。執行順序：migration → `import_permit_archive.py` → `enrich_companies_tax.py` → `build_brands.py`。
- **公司頁指標（`/api/companies/[id]`，查詢時計算、不落表）**：
  去化＝預售成交戶數（`unit_number`＋樓層去重）÷ 備查總戶數；開賣半年去化只在「第一筆成交 + 183 天」
  早於資料截止日前 60 天時計算（實價登錄揭露時滯）。轉手＝完工後成屋交易（經 `project_address_map`
  高信心配對、排除特殊關係／親友／解約／車位拆算／店面）中位單價 vs 預售中位單價，兩邊各需 ≥5 筆，
  相隔滿 1 年才年化。第二階段資料表不存在時，搜尋退回舊版 SQL、公司頁只顯示第一階段內容。
- **座標補齊（`building_locations`）**：新交易帶來的新地址/新建案沒有座標就不會出現在地圖上
  （個案統計等不需座標的頁面不受影響）。`fetch_locations_v2.py`（Mapbox geocoding）已排進
  每次月度更新（在公司補資料、重算在售建案、清快取之前），增量模式——已有座標的 `location_key` 自動跳過，只查新地址。
  需要 `MAPBOX_TOKEN`（repo secret，免費額度 10 萬次/月）。
- **在售建案（`sales_projects`、`sales_project_reviews`）**：`build_sales_projects.py` 用備查清單、預售成交、完工登記日
  推估每案的銷售狀態與工程狀態，供 `/selling` 地圖使用（預設試算，`--write` 才寫入；只更新有變的列；案數少兩成以上會停止寫入）。
  - 狀態規則寫在腳本開頭：近 6 個月有預售申報＝高信心在售、6～12 個月＝中；已申報 ≥95% 戶數＝推估完銷；
    完工後用「該戶第一次成交、且不是預售交屋的重複申報」推估首售（實價登錄沒有賣方欄位，可能混到屋主轉售）。
  - 位置用臺南市「宗地地號經緯度」開放資料（data.gov.tw 179440）對備查地號，命中約 95%；對不到才退到路段、地段中心。
    只下載有新案或地號變動的行政區檔案，對不到的案子每月第一旬重試。
  - 開工日只有 112 年以前可查，之後一律標「未知」，不用發照日去猜。
  - 人工確認存在另一張表，重算不會蓋掉；合併規則（含「確認後又有成交 → 需重新確認」）在 `src/lib/selling.ts` 的 `mergeReview`。
    備註是內部筆記，公開的 `/api/selling` 不會帶，要密碼走 `GET /api/selling/review` 讀。
  - ⚠️ 591 服務條款第 30 條禁止爬蟲、樂居擋自動讀取：網站只放查詢連結給人點，程式不可以去抓，也不存它們的內容。
- **清快取**：網站查詢以 `unstable_cache` 快取 1 小時。workflow 最後一步跑 `scripts/revalidate_cache.py`
  （前面步驟失敗也照跑），對 `/api/revalidate` 送出用 `SUPABASE_SERVICE_ROLE_KEY` 算的 HMAC 簽章（不另設密鑰、金鑰本身不送出），讓 `transactions` 標籤立即失效。
  本機手動跑爬蟲或改資料後也要手動跑一次，否則最多 1 小時後才會看到新資料。
  （實例：2026-12-21 本機補跑後資料庫已有 115/11 預售 68 筆，正式站地圖卻回 0 個點，就是快取未失效。）

---

## 公會開放資料更新流程（tnh-opendata.yml）

對應 `scripts/fetch_tnh_opendata.py`，每月 3 日執行，模式與上圖相同：

1. 依各資料集期別規則推算該抓的期別（建照/使照＝民國年月、餘屋＝民國年＋季）
2. 逐期下載 JSON，**404（尚未發布）或全 0 缺口檔自動跳過**，下次再補
3. upsert 寫入 `supply_permits` / `unsold_new_houses`
4. 交易資料集不入庫：上游無逐筆資料且僅保留最新一期，供需對照改用自家 `transactions` 表
