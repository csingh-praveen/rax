/** Invoice arithmetic for the on-screen editor; the API works it out the same way when saving. */
export const r2 = (n: number) => Math.round(n * 100) / 100;
export const lineAmount = (rate: number, base: number, qty: number) => (Number(base) ? r2(Number(rate) / Number(base) * Number(qty)) : 0);
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monYear = (iso: string) => (iso ? `${MON[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}` : '');
export const dmy = (iso: string) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}-${MON[Number(iso.slice(5, 7)) - 1]}-${iso.slice(0, 4)}` : iso ?? '');

export function gstSplit(subtotal: number, clientState: string | null, companyState: string, rate: number, supplyType = 'B2B') {
  if (supplyType === 'SEZWOP' || supplyType === 'EXPWOP') return { cgst: 0, sgst: 0, igst: 0 };
  const tax = r2(subtotal * rate / 100);
  if (supplyType !== 'B2B' && supplyType !== 'DEXP') return { cgst: 0, sgst: 0, igst: tax };
  if (clientState && clientState === companyState) return { cgst: r2(tax / 2), sgst: r2(tax - r2(tax / 2)), igst: 0 };
  return { cgst: 0, sgst: 0, igst: tax };
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const two = (n: number) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + ONES[n % 10] : ''}`);
const three = (n: number) => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : '', n % 100 ? two(n % 100) : ''].filter(Boolean).join(' ');
export function inrInWords(amount: number): string {
  const rupees = Math.floor(Math.round(amount * 100) / 100), paise = Math.round((amount - rupees) * 100);
  const parts: string[] = [];
  let n = rupees;
  const crore = Math.floor(n / 1e7); n %= 1e7;
  const lakh = Math.floor(n / 1e5); n %= 1e5;
  const thousand = Math.floor(n / 1e3); n %= 1e3;
  if (crore) parts.push(`${crore >= 100 ? three(Math.floor(crore / 100) * 100 + (crore % 100)) : two(crore)} Crore`.replace(/^ /, ''));
  if (lakh) parts.push(`${two(lakh)} Lakh`);
  if (thousand) parts.push(`${two(thousand)} Thousand`);
  if (n) parts.push(three(n));
  const words = parts.join(' ') || 'Zero';
  return `Rupees ${words}${paise ? ` and ${two(paise)} Paise` : ''} Only`;
}
