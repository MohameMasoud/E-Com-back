import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/**
 * Exact decimal-to-minor-unit conversion (e.g., SAR "149.50" -> 14950 halalas).
 * Never uses JavaScript floating-point multiplication.
 */
export function decimalToMinorUnits(amountDecimal: string, precision = 2): number {
  const dec = new Prisma.Decimal(amountDecimal);
  if (dec.lte(0)) {
    throw new BadRequestException('Payment amount must be greater than zero');
  }
  const factor = new Prisma.Decimal(10).pow(precision);
  const scaled = dec.mul(factor);
  if (!scaled.isInteger()) {
    throw new BadRequestException(`Amount ${amountDecimal} exceeds ${precision} decimal places`);
  }
  const intVal = scaled.toNumber();
  if (!Number.isSafeInteger(intVal) || intVal <= 0) {
    throw new BadRequestException('Amount exceeds safe integer range for minor units');
  }
  return intVal;
}

/**
 * Exact minor-unit integer to fixed decimal string (e.g., 14950 -> "149.50").
 */
export function minorUnitsToDecimalString(minorUnits: number, precision = 2): string {
  if (!Number.isInteger(minorUnits) || minorUnits < 0) {
    throw new BadRequestException('Minor unit amount must be a non-negative integer');
  }
  const factor = new Prisma.Decimal(10).pow(precision);
  return new Prisma.Decimal(minorUnits).div(factor).toFixed(precision);
}
