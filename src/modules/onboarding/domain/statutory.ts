/* Statutory figures for the salary step (BR-ONB-007): computed on the server from the salary lines, never taken from
   the client. A port of the frontend's `lib/payroll.ts` — **indicative**: payroll confirms the rates (Q10a–c: Kerala
   professional tax for every India location? UAE pension base = total or basic?). Employee deductions are saved as
   salary lines at submit (O1b); employer figures are for display only. Amounts are monthly, in the location's
   currency, as numbers rounded like the frontend (r0 = whole, r2 = two decimals). */

const r0 = Math.round;
const r2 = (n: number) => Math.round(n * 100) / 100;
const pos = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

export const PF_WAGE_CEILING = 15_000;
export const ESI_WAGE_LIMIT = 21_000;

/** Kerala professional tax for a half-year's gross (slab → tax). */
export function keralaPtHalfYear(halfYearGross: number): number {
  const slabs: [number, number][] = [
    [125_000, 1_250],
    [100_000, 1_000],
    [45_000, 750],
    [30_000, 600],
    [18_000, 450],
    [12_000, 320],
  ];
  return slabs.find(([from]) => halfYearGross >= from)?.[1] ?? 0;
}

export interface IndiaInput {
  basic: number;
  hra: number;
  fixed: number;
  other: number;
  /** Voluntary PF on the full wage, above the ceiling. */
  pfOnFullWage: boolean;
}

export function indiaFigures(i: IndiaInput) {
  const basic = pos(i.basic);
  const gross = basic + pos(i.hra) + pos(i.fixed) + pos(i.other);
  const wages = Math.max(basic, gross * 0.5);
  const pfWage = i.pfOnFullWage ? wages : Math.min(wages, PF_WAGE_CEILING);
  const epsWage = Math.min(pfWage, PF_WAGE_CEILING);
  const epfEmployee = r0(pfWage * 0.12);
  const eps = r0(epsWage * 0.0833);
  const epfEmployer = r0(pfWage * 0.12) - eps;
  const edli = r0(epsWage * 0.005);
  const admin = r0(pfWage * 0.005);
  const esiApplies = gross > 0 && gross <= ESI_WAGE_LIMIT;
  const esiEmployee = esiApplies ? Math.ceil(gross * 0.0075) : 0;
  const esiEmployer = esiApplies ? Math.ceil(gross * 0.0325) : 0;
  const professionalTax = r2(keralaPtHalfYear(gross * 6) / 6);
  const employerContributions = epfEmployer + eps + edli + admin + esiEmployer;
  const gratuity = r2((wages * 15) / 26 / 12);
  return {
    gross,
    wages,
    pfWage,
    epfEmployee,
    esiEmployee,
    professionalTax,
    employeeStatutory: r2(epfEmployee + esiEmployee + professionalTax),
    epfEmployer,
    eps,
    edli,
    admin,
    esiEmployer,
    employerContributions,
    gratuity,
    monthlyCtc: r2(gross + employerContributions + gratuity),
  };
}

export interface UaeInput {
  basic: number;
  /** Basic + transportation + accommodation. */
  total: number;
  /** UAE national (pension applies). */
  national: boolean;
}

export function uaeFigures(i: UaeInput) {
  const basic = pos(i.basic);
  const total = pos(i.total);
  const iloe = basic <= 0 ? 0 : basic <= 16_000 ? 5 : 10;
  const base = Math.min(total, 70_000);
  const pensionEmployee = i.national ? r2(base * 0.11) : 0;
  const pensionGovernment = i.national && base > 0 && base < 20_000 ? r2(base * 0.025) : 0;
  const pensionEmployer = i.national ? r2(base * 0.15 - pensionGovernment) : 0;
  return {
    total,
    iloe,
    pensionEmployee,
    pensionGovernment,
    pensionEmployer,
    gratuityFirstFive: r2((basic * 21) / 30 / 12),
    gratuityAfterFive: r2(basic / 12),
    netPay: r2(total - pensionEmployee),
  };
}

/** The earnings lines of each location template (frontend P:57-60) and the typed deductions. */
export const EARNINGS = {
  INDIA: ['Basic', 'House Rent Allowance', 'Fixed Allowance', 'Other Allowance'],
  UAE: ['Basic Salary', 'Transportation Allowance', 'Accommodation Allowance'],
} as const;
export const TYPED_DEDUCTIONS = { INDIA: ['Advance Amount', 'Other Deductions'], UAE: [] } as const;

export type Template = 'UAE' | 'INDIA';
export interface MoneyLine {
  label: string;
  amount: string;
}

const amountOf = (lines: readonly MoneyLine[], label: string) =>
  Number(lines.find((l) => l.label === label)?.amount ?? 0);

export interface StatutoryPreview {
  /** The employee's statutory deductions, as salary lines (amount > 0 only). */
  deductions: MoneyLine[];
  /** Display-only figures (employer contributions, gratuity, CTC / ILOE, pension). */
  figures: Record<string, number>;
  /** Gross − employee statutory − typed deductions. */
  netPay: number;
}

const money = (n: number) => n.toFixed(2);

/** BR-ONB-007: the statutory preview for a location template from the earnings and typed deductions. */
export function statutoryPreview(
  template: Template,
  earnings: readonly MoneyLine[],
  typedDeductions: readonly MoneyLine[],
  opts: { pfOnFullWage: boolean; uaeNational: boolean },
): StatutoryPreview {
  const typed = typedDeductions.reduce((n, l) => n + pos(Number(l.amount)), 0);
  if (template === 'INDIA') {
    const f = indiaFigures({
      basic: amountOf(earnings, 'Basic'),
      hra: amountOf(earnings, 'House Rent Allowance'),
      fixed: amountOf(earnings, 'Fixed Allowance'),
      other: amountOf(earnings, 'Other Allowance'),
      pfOnFullWage: opts.pfOnFullWage,
    });
    const deductions = [
      { label: 'EPF Contribution', amount: f.epfEmployee },
      { label: 'ESI Contribution', amount: f.esiEmployee },
      { label: 'Professional Tax', amount: f.professionalTax },
    ]
      .filter((d) => d.amount > 0)
      .map((d) => ({ label: d.label, amount: money(d.amount) }));
    return { deductions, figures: f, netPay: r2(f.gross - f.employeeStatutory - typed) };
  }
  const total = earnings.reduce((n, l) => n + pos(Number(l.amount)), 0);
  const f = uaeFigures({ basic: amountOf(earnings, 'Basic Salary'), total, national: opts.uaeNational });
  const deductions =
    f.pensionEmployee > 0 ? [{ label: 'Pension (employee 11%)', amount: money(f.pensionEmployee) }] : [];
  return { deductions, figures: f, netPay: r2(f.netPay - typed) };
}
