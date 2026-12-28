import { decimalToMinorUnits, minorUnitsToDecimalString } from '../src/modules/payments/utils/money.util';

describe('Exact SAR to Halalas conversion (zero float drift)', () => {
  it('converts standard SAR decimal strings accurately', () => {
    expect(decimalToMinorUnits('1.00', 2)).toBe(100);
    expect(decimalToMinorUnits('19.99', 2)).toBe(1999);
    expect(decimalToMinorUnits('249.50', 2)).toBe(24950);
    expect(decimalToMinorUnits('0.01', 2)).toBe(1);
  });

  it('converts halalas integers back to fixed decimal strings', () => {
    expect(minorUnitsToDecimalString(100, 2)).toBe('1.00');
    expect(minorUnitsToDecimalString(1999, 2)).toBe('19.99');
    expect(minorUnitsToDecimalString(0, 2)).toBe('0.00');
  });

  it('rejects non-positive or over-precision amounts', () => {
    expect(() => decimalToMinorUnits('0.00', 2)).toThrow();
    expect(() => decimalToMinorUnits('-5.00', 2)).toThrow();
    expect(() => decimalToMinorUnits('10.123', 2)).toThrow();
  });
});
