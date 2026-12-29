/**
 * One coin price in KRW. Upbit lists coins far below 1,000 KRW, and rounding those to whole won turned 0.0123 into "₩0" and hid the
 * difference between 12.1 and 12.4. Amounts of money (balances, profit, fees) keep whole won; use this for prices only.
 */
export function krwPrice(value: number): string {
  const size = Math.abs(value);
  const digits = size >= 1000 ? { maximumFractionDigits: 0 } : size >= 1 ? { maximumFractionDigits: 2 } : { maximumSignificantDigits: 4 };
  return `₩${value.toLocaleString("ko-KR", digits)}`;
}
