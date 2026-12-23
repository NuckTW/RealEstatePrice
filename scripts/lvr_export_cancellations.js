/*
 * 從內政部實價登錄官網（lvr.land.moi.gov.tw）匯出「預售屋解約」查詢結果成 JSON
 *
 * 為什麼要這個：開放資料（季檔、批次檔）不會補上後來才發生的解約，
 * 官網即時查詢才是解約的真實狀態，所以要定期從官網匯出，再用
 * scripts/import_live_cancellations.py 對資料庫配對、搬到 presale_cancellations。
 *
 * 用法（每月一次即可）：
 *   1. 開 https://lvr.land.moi.gov.tw/ →「預售屋查詢」
 *   2. 縣市選「臺南市」、鄉鎮市區不選；交易期間一次查一年左右（避免結果被截斷）
 *   3. 按「進階條件」→ 勾「預售屋解約註記」→ 搜尋
 *   4. 在結果頁按 F12（Mac：⌥⌘J）開 Console，貼上本檔全部內容按 Enter
 *   5. 會下載 lvr_cancellations_<縣市>_<簽約起>_<簽約迄>.json，放到 data/lvr_live_cancellations/
 *
 * 防呆：
 *   - 結果裡只要有一筆沒有「解約」字樣就拒絕匯出（代表忘了勾解約註記，匯進去會誤搬正常成交）
 *   - 只允許單一縣市
 */
(() => {
  // 官網首頁是 frameset，查詢結果在 frame 裡；兩種情況都找得到
  const wins = [window, ...Array.from(window.frames || [])];
  let rows = null;
  for (const w of wins) {
    try {
      if (w.common && Array.isArray(w.common.currentJson)) { rows = w.common.currentJson; break; }
    } catch (e) { /* 跨網域 frame 讀不到，略過 */ }
  }
  if (!rows || rows.length === 0) {
    console.error('找不到查詢結果（common.currentJson）。請先在「預售屋查詢」按搜尋，結果出來後再執行。');
    return;
  }

  // 防呆 1：每一筆都要有解約註記
  const notCancel = rows.filter(r => !/解約/.test(r.cinfo || ''));
  if (notCancel.length) {
    console.error(`有 ${notCancel.length} 筆不是解約件，請確認進階條件有勾「預售屋解約註記」後重新搜尋。已取消匯出。`);
    return;
  }
  // 防呆 2：單一縣市
  const cities = [...new Set(rows.map(r => r.city))];
  if (cities.length !== 1) {
    console.error(`結果含多個縣市（${cities.join(',')}），請只選一個縣市。已取消匯出。`);
    return;
  }

  // 民國「115/10/01」→ 排序用字串
  const signs = rows.map(r => r.e).filter(Boolean).sort();
  const minE = signs[0].replace(/\//g, '');
  const maxE = signs[signs.length - 1].replace(/\//g, '');

  // sq 是官網加密欄位、pimg 是圖示檔名，對我們沒用，其餘原樣保留
  const clean = rows.map(r => {
    const o = { ...r };
    delete o.sq;
    delete o.pimg;
    return o;
  });

  const payload = {
    source: 'lvr.land.moi.gov.tw 預售屋查詢（預售屋解約註記）',
    exported_at: new Date().toISOString(),
    city: cities[0],
    count: clean.length,
    sign_min: signs[0],
    sign_max: signs[signs.length - 1],
    rows: clean,
  };

  const blob = new Blob([JSON.stringify(payload, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `lvr_cancellations_${cities[0]}_${minE}_${maxE}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  console.log(`✅ 已匯出 ${clean.length} 筆（簽約 ${signs[0]}～${signs[signs.length - 1]}）→ ${a.download}`);
  if (clean.length >= 1000) {
    console.warn('筆數超過 1,000：若剛好是整數（如 2000、5000）可能被官網截斷，請把交易期間切短重查。');
  }
})();
