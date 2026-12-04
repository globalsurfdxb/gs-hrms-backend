import { indiaFigures, keralaPtHalfYear, statutoryPreview, uaeFigures } from './statutory.js';

describe('BR-ONB-007 statutory figures (indicative, as lib/payroll.ts)', () => {
  it('India: PF on the capped wage, ESI only up to 21,000 gross, Kerala professional tax', () => {
    const f = indiaFigures({ basic: 20_000, hra: 8_000, fixed: 2_000, other: 0, pfOnFullWage: false });
    expect(f).toMatchObject({ gross: 30_000, wages: 20_000, pfWage: 15_000, epfEmployee: 1_800, esiEmployee: 0 });
    expect(f.eps).toBe(1_250);
    expect(f.epfEmployer).toBe(550);
    expect(f.professionalTax).toBe(208.33); // 180,000 a half-year → 1,250 ÷ 6
    expect(f.gratuity).toBe(961.54);

    const low = indiaFigures({ basic: 12_000, hra: 4_000, fixed: 0, other: 0, pfOnFullWage: false });
    expect(low.esiEmployee).toBe(120); // ceil(16,000 × 0.75 %)
    expect(low.esiEmployer).toBe(520);
  });

  it('India: PF on the full wage when chosen', () => {
    expect(indiaFigures({ basic: 40_000, hra: 0, fixed: 0, other: 0, pfOnFullWage: true }).epfEmployee).toBe(4_800);
  });

  it('Kerala slabs', () => {
    expect(keralaPtHalfYear(11_999)).toBe(0);
    expect(keralaPtHalfYear(12_000)).toBe(320);
    expect(keralaPtHalfYear(125_000)).toBe(1_250);
  });

  it('UAE: ILOE by basic, pension only for nationals on the capped total', () => {
    expect(uaeFigures({ basic: 10_000, total: 15_000, national: false })).toMatchObject({
      iloe: 5,
      pensionEmployee: 0,
      netPay: 15_000,
    });
    expect(uaeFigures({ basic: 30_000, total: 80_000, national: true })).toMatchObject({
      iloe: 10,
      pensionEmployee: 7_700,
      pensionGovernment: 0,
      pensionEmployer: 10_500,
    });
    expect(uaeFigures({ basic: 10_000, total: 15_000, national: true }).pensionGovernment).toBe(375);
  });

  it('the preview gives the employee deductions as salary lines and the net pay', () => {
    const p = statutoryPreview(
      'INDIA',
      [
        { label: 'Basic', amount: '20000' },
        { label: 'House Rent Allowance', amount: '8000' },
        { label: 'Fixed Allowance', amount: '2000' },
      ],
      [{ label: 'Advance Amount', amount: '500' }],
      { pfOnFullWage: false, uaeNational: false },
    );
    expect(p.deductions).toEqual([
      { label: 'EPF Contribution', amount: '1800.00' },
      { label: 'Professional Tax', amount: '208.33' },
    ]);
    expect(p.netPay).toBe(27_491.67);
    const uae = statutoryPreview('UAE', [{ label: 'Basic Salary', amount: '10000' }], [], {
      pfOnFullWage: false,
      uaeNational: true,
    });
    expect(uae.deductions).toEqual([{ label: 'Pension (employee 11%)', amount: '1100.00' }]);
  });
});
