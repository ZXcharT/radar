// Shared by the dashboard and research minute screens. Operate on confirmed
// candidates BEFORE filtering peers, without changing their baseline history.
export const isA500 = symbol => symbol === 'sh563360' || symbol === 'sz159352';

export function a500Gate(days, date) {
  const dates = [...days.keys()].filter(d => d < date).sort().slice(-4);
  if (dates.length !== 4) return 2e8;
  const totals = [];
  for (const d of dates) {
    const day = days.get(d);
    if (day?.length !== 240) return 2e8;
    let total = 0;
    for (const bar of day) {
      if (!Number.isFinite(bar?.amount) || bar.amount < 0) return 2e8;
      total += bar.amount;
    }
    if (!(total > 0)) return 2e8;
    totals.push(total);
  }
  totals.sort((a,b) => a-b);
  return Math.min(2e8, Math.max(1e8, .04 * (totals[1] + totals[2]) / 2));
}

export function passesA500(event, pair, bars, gate = 2e8, limit = 0) {
  const {symbol, start, end, amount} = event;
  if (end <= start) return false;
  if (pair.some(other => other.symbol !== symbol && isA500(other.symbol) &&
      other.end > other.start && other.start <= end && start <= other.end &&
      amount + other.amount >= 2e8)) return true;

  const enough = (cash, length) => cash >= gate || (length >= 3 && cash >= 1.5e8);
  if (!enough(amount, end-start+1)) return false;
  if (!limit || end === start+1 || end === 119 || end === 236 || bars[end+1]) return true;

  // For uneven, still-growing solo runs, wait for 3/4 of the minutes to
  // clear the original local volume floor. Replaying prefixes keeps an
  // earlier confirmation stable after a refresh, without storing UI state.
  let high = 0, cash = 0;
  for (let i=start; i<=end; i++) {
    const length = i-start+1;
    cash += bars[i].amount;
    if (bars[i].volume >= limit) high++;
    if (length >= 2 && 4*high >= 3*length && enough(cash,length)) return true;
  }
  return false;
}
