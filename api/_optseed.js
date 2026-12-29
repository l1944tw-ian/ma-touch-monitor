// 週選掛牌基準種子（v88）：由 ~/workspace/gpt-sma266-fix/iv-baselines/baselines_2026Q4.json
// 產生（2026-12-28 回補，22 期，掛牌日 2026-10-02 至 2026-12-28）。
// 每期取最接近掛牌日標的開盤（underlyingOpen）的履約價為價平，
// atmStraddle = 該履約價 Call 開盤價＋Put 開盤價（多數履約價掛牌日無成交，
// 期交所每日檔開盤價為空，atmSource 多為 settlement_fallback＝當日結算價，
// 與 REPORT.md 口徑一致；'open' 為真開盤成交價）。
// birthIndex = atmStraddle / underlyingOpen / sqrt(掛牌 08:45 到到期 13:30 的天數)，
// 與 _options.js 的 normalizedIndex 同一公式，百分位歷史池以這組值為種子。
// 2026-12-28 之後掛牌的新一期由取樣器在掛牌日自動擷取基準存 KV，不靠本檔。
export const OPT_SEED = [
  {"code":"202610F3","kind":"F","listed":"2026-10-02","expiry":"2026-10-16","expiryDeferred":false,"underlyingOpen":48552,"atmStrike":48550,"atmStraddle":1415,"atmSource":"settlement_fallback","birthIndex":0.007735},
  {"code":"202610F4","kind":"F","listed":"2026-10-12","expiry":"2026-10-23","expiryDeferred":false,"underlyingOpen":48975,"atmStrike":48950,"atmStraddle":1460,"atmSource":"settlement_fallback","birthIndex":0.008909},
  {"code":"202610W4","kind":"W","listed":"2026-10-14","expiry":"2026-10-28","expiryDeferred":false,"underlyingOpen":48789,"atmStrike":48800,"atmStraddle":1570,"atmSource":"settlement_fallback","birthIndex":0.00854},
  {"code":"202610F5","kind":"F","listed":"2026-10-16","expiry":"2026-10-30","expiryDeferred":false,"underlyingOpen":47228,"atmStrike":47250,"atmStraddle":1725,"atmSource":"settlement_fallback","birthIndex":0.009693},
  {"code":"202611W1","kind":"W","listed":"2026-10-21","expiry":"2026-11-04","expiryDeferred":false,"underlyingOpen":47240,"atmStrike":47250,"atmStraddle":1820,"atmSource":"settlement_fallback","birthIndex":0.010225},
  {"code":"202611F1","kind":"F","listed":"2026-10-27","expiry":"2026-11-06","expiryDeferred":false,"underlyingOpen":46505,"atmStrike":46500,"atmStraddle":1675,"atmSource":"settlement_fallback","birthIndex":0.011279},
  {"code":"202611W2","kind":"W","listed":"2026-10-28","expiry":"2026-11-11","expiryDeferred":false,"underlyingOpen":46971,"atmStrike":46950,"atmStraddle":1800,"atmSource":"settlement_fallback","birthIndex":0.01017},
  {"code":"202611F2","kind":"F","listed":"2026-10-30","expiry":"2026-11-13","expiryDeferred":false,"underlyingOpen":45410,"atmStrike":45400,"atmStraddle":1975,"atmSource":"settlement_fallback","birthIndex":0.011543},
  {"code":"202611F3","kind":"F","listed":"2026-11-06","expiry":"2026-11-20","expiryDeferred":false,"underlyingOpen":38888,"atmStrike":38900,"atmStraddle":3300,"atmSource":"settlement_fallback","birthIndex":0.022521},
  {"code":"202611W4","kind":"W","listed":"2026-11-11","expiry":"2026-11-25","expiryDeferred":false,"underlyingOpen":42942,"atmStrike":42950,"atmStraddle":2770,"atmSource":"settlement_fallback","birthIndex":0.017119},
  {"code":"202611F4","kind":"F","listed":"2026-11-13","expiry":"2026-11-27","expiryDeferred":false,"underlyingOpen":43925,"atmStrike":43900,"atmStraddle":2280,"atmSource":"settlement_fallback","birthIndex":0.013776},
  {"code":"202612W1","kind":"W","listed":"2026-11-18","expiry":"2026-12-02","expiryDeferred":false,"underlyingOpen":40950,"atmStrike":40950,"atmStraddle":2880,"atmSource":"settlement_fallback","birthIndex":0.018665},
  {"code":"202612F1","kind":"F","listed":"2026-11-20","expiry":"2026-12-04","expiryDeferred":false,"underlyingOpen":37550,"atmStrike":37550,"atmStraddle":3485,"atmSource":"settlement_fallback","birthIndex":0.024631},
  {"code":"202612W2","kind":"W","listed":"2026-11-25","expiry":"2026-12-09","expiryDeferred":false,"underlyingOpen":38450,"atmStrike":38400,"atmStraddle":3740,"atmSource":"settlement_fallback","birthIndex":0.025814},
  {"code":"202612F2","kind":"F","listed":"2026-11-27","expiry":"2026-12-11","expiryDeferred":false,"underlyingOpen":39525,"atmStrike":39500,"atmStraddle":3220,"atmSource":"settlement_fallback","birthIndex":0.021621},
  {"code":"202612F3","kind":"F","listed":"2026-12-04","expiry":"2026-12-18","expiryDeferred":false,"underlyingOpen":42380,"atmStrike":42400,"atmStraddle":2450,"atmSource":"open","birthIndex":0.015342},
  {"code":"202612W4","kind":"W","listed":"2026-12-09","expiry":"2026-12-23","expiryDeferred":false,"underlyingOpen":38880,"atmStrike":38900,"atmStraddle":2550,"atmSource":"settlement_fallback","birthIndex":0.017406},
  {"code":"202612F4","kind":"F","listed":"2026-12-11","expiry":"2026-12-28","expiryDeferred":true,"underlyingOpen":37500,"atmStrike":37500,"atmStraddle":2890,"atmSource":"settlement_fallback","birthIndex":0.018584},
  {"code":"202612W5","kind":"W","listed":"2026-12-16","expiry":"2026-12-30","expiryDeferred":false,"underlyingOpen":35590,"atmStrike":35600,"atmStraddle":2970,"atmSource":"settlement_fallback","birthIndex":0.022147},
  {"code":"202701F1","kind":"F","listed":"2026-12-18","expiry":"2027-01-04","expiryDeferred":true,"underlyingOpen":39500,"atmStrike":39500,"atmStraddle":2240,"atmSource":"settlement_fallback","birthIndex":0.013675},
  {"code":"202701W1","kind":"W","listed":"2026-12-23","expiry":"2027-01-06","expiryDeferred":false,"underlyingOpen":38926,"atmStrike":38950,"atmStraddle":2563,"atmSource":"settlement_fallback","birthIndex":0.017474},
  {"code":"202701F2","kind":"F","listed":"2026-12-28","expiry":"2027-01-08","expiryDeferred":false,"underlyingOpen":37966,"atmStrike":37950,"atmStraddle":2130,"atmSource":"settlement_fallback","birthIndex":0.016765},
];
export const OPT_SEED_BY_CODE = Object.fromEntries(OPT_SEED.map(s => [s.code, s]));
