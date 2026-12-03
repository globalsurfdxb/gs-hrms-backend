/* BR-HIR-016 — the India offer breakup (frontend lib/hiringLetters.ts indiaBreakup + lib/payroll.ts keralaPt*). Pure.
   The offer lines are the yearly gross components; everything else is worked out from them, monthly:
   EPF at 12% of Basic up to INR 1,800 a month, Kerala professional tax by half-yearly slab, no TDS under the new
   regime, employer PF equal to the employee share, gratuity at 15/26 of a month's Basic. Display figures only — the
   amounts stored on the offer are the lines and their total. */

/** Kerala professional tax for half a year of gross salary (slabs revised with effect from 1 Oct 2024). */
const KERALA_PT_SLABS: readonly [from: number, tax: number][] = [
  [125000, 1250],
  [100000, 1000],
  [45000, 750],
  [30000, 600],
  [18000, 450],
  [12000, 320],
];

export const EPF_RATE = 0.12;
export const EPF_CAP_MONTHLY = 1800;

export function keralaPtHalfYear(halfYearGross: number): number {
  return KERALA_PT_SLABS.find(([from]) => halfYearGross >= from)?.[1] ?? 0;
}

export const keralaPtMonthly = (monthlyGross: number): number => keralaPtHalfYear(monthlyGross * 6) / 6;

export interface IndiaBreakup {
  basic: number;
  hra: number;
  other: number;
  gross: number;
  epf: number;
  professionalTax: number;
  takeHome: number;
  employerPf: number;
  ctcExGratuity: number;
  gratuity: number;
  /** Total monthly cost to company. */
  ctc: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** From yearly lines (label + amount) to the monthly breakup. Basic = "Basic", HRA = "House Rent Allowance", the rest
    = "Special Allowance" + "Other Allowance" (the frontend's India line labels); other labels are not counted. */
export function indiaBreakup(lines: readonly { label: string; amount: number }[]): IndiaBreakup {
  const yearly = (...labels: string[]) =>
    lines.filter((l) => labels.includes(l.label)).reduce((n, l) => n + (l.amount > 0 ? l.amount : 0), 0);
  const basic = yearly('Basic') / 12;
  const hra = yearly('House Rent Allowance') / 12;
  const other = yearly('Special Allowance', 'Other Allowance') / 12;
  const gross = basic + hra + other;
  const epf = Math.min(basic * EPF_RATE, EPF_CAP_MONTHLY);
  const pt = keralaPtMonthly(gross);
  const gratuity = (basic * 15) / 26 / 12;
  const ctcEx = gross + epf;
  return {
    basic: round2(basic),
    hra: round2(hra),
    other: round2(other),
    gross: round2(gross),
    epf: round2(epf),
    professionalTax: round2(pt),
    takeHome: round2(gross - epf - pt),
    employerPf: round2(epf),
    ctcExGratuity: round2(ctcEx),
    gratuity: round2(gratuity),
    ctc: round2(ctcEx + gratuity),
  };
}
