// Fixed public response shared by the quote service and the compact dashboard.
const names = ['沪深宽基', '上证50', '科创50', '创业板指', '沪深300', '中证500', '中证A500', '中证1000', '中证2000'];
const validDate = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) &&
  Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;

export function readPenetrationSummary(data) {
  const { schema, date, rows } = data ?? {};
  if (schema !== 'onechart-etf-penetration-v1' || !validDate(date) || !Array.isArray(rows) ||
      rows.length !== names.length || !rows.some(r => r?.date === date)) throw Error('穿透率摘要无效');
  return { schema, date, rows: rows.map((r, i) => {
    const { name, start, date: end, days, ratio, rank } = r ?? {};
    const valid = days === 0 ? [start, end, ratio, rank].every(v => v === null) :
      Number.isSafeInteger(days) && days > 0 && validDate(start) && validDate(end) &&
      start <= end && end <= date && Number.isFinite(ratio) && ratio > 0 &&
      (days === 1 ? rank === null : Number.isFinite(rank) && rank >= 0 && rank <= 100);
    if (name !== names[i] || !valid) throw Error('宽基穿透率数据异常');
    // Never forward extra fields even if a producer accidentally adds them.
    return { name, start, date: end, days, ratio, rank };
  }) };
}
