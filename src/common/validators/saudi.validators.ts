import {
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
} from 'class-validator';

export const SAUDI_PHONE_REGEX = /^05\d{8}$/;
export const STRONG_PASSWORD_REGEX = /^(?=.*[A-Za-z])(?=.*\d).{8,}$/;
export const OTP_CODE_REGEX = /^\d{6}$/;
export const SAUDI_IBAN_REGEX = /^SA[0-9]{22}$/;
export const COUPON_CODE_REGEX = /^[A-Z0-9_-]{3,32}$/;

/**
 * Validates Saudi IBAN format (^SA[0-9]{22}$) and ISO-13616 Mod-97 checksum.
 */
export function isValidSaudiIban(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const normalized = value.replace(/\s+/g, '').toUpperCase();
  if (!SAUDI_IBAN_REGEX.test(normalized)) {
    return false;
  }

  // Move first 4 characters to the end and convert letters A-Z -> 10-35
  const rearranged = normalized.slice(4) + normalized.slice(0, 4);
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i += 1) {
    const ch = rearranged.charCodeAt(i);
    if (ch >= 48 && ch <= 57) {
      remainder = (remainder * 10 + (ch - 48)) % 97;
    } else if (ch >= 65 && ch <= 90) {
      const expanded = ch - 55; // A=10 .. Z=35
      remainder = (remainder * 100 + expanded) % 97;
    } else {
      return false;
    }
  }
  return remainder === 1;
}

export function IsSaudiPhone(validationOptions?: ValidationOptions): PropertyDecorator {
  return (object: object, propertyName: string | symbol) => {
    registerDecorator({
      name: 'isSaudiPhone',
      target: object.constructor,
      propertyName: String(propertyName),
      options: {
        message: 'رقم الجوال السعودي يجب أن يبدأ بـ 05 ويتكون من 10 أرقام (05XXXXXXXX)',
        ...validationOptions,
      },
      validator: {
        validate(value: unknown): boolean {
          return typeof value === 'string' && SAUDI_PHONE_REGEX.test(value.trim());
        },
      },
    });
  };
}

export function IsStrongPassword(validationOptions?: ValidationOptions): PropertyDecorator {
  return (object: object, propertyName: string | symbol) => {
    registerDecorator({
      name: 'isStrongPassword',
      target: object.constructor,
      propertyName: String(propertyName),
      options: {
        message: 'كلمة المرور يجب أن تكون 8 أحرف على الأقل وتحتوي على حروف وأرقام',
        ...validationOptions,
      },
      validator: {
        validate(value: unknown): boolean {
          return typeof value === 'string' && STRONG_PASSWORD_REGEX.test(value);
        },
      },
    });
  };
}

export function IsSaudiIban(validationOptions?: ValidationOptions): PropertyDecorator {
  return (object: object, propertyName: string | symbol) => {
    registerDecorator({
      name: 'isSaudiIban',
      target: object.constructor,
      propertyName: String(propertyName),
      options: {
        message: 'رقم الآيبان السعودي غير صالح (يجب أن يبدأ بـ SA ويليه 22 رقماً ويطابق Mod-97)',
        ...validationOptions,
      },
      validator: {
        validate(value: unknown): boolean {
          return isValidSaudiIban(value);
        },
      },
    });
  };
}

export function IsOtpCode(validationOptions?: ValidationOptions): PropertyDecorator {
  return (object: object, propertyName: string | symbol) => {
    registerDecorator({
      name: 'isOtpCode',
      target: object.constructor,
      propertyName: String(propertyName),
      options: {
        message: 'رمز التحقق OTP يجب أن يتكون من 6 أرقام',
        ...validationOptions,
      },
      validator: {
        validate(value: unknown): boolean {
          return typeof value === 'string' && OTP_CODE_REGEX.test(value.trim());
        },
      },
    });
  };
}

export function IsAfterDateField(
  otherProperty: string,
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  return (object: object, propertyName: string | symbol) => {
    registerDecorator({
      name: 'isAfterDateField',
      target: object.constructor,
      propertyName: String(propertyName),
      constraints: [otherProperty],
      options: {
        message: `${String(propertyName)} must be after ${otherProperty}`,
        ...validationOptions,
      },
      validator: {
        validate(value: unknown, args: ValidationArguments): boolean {
          if (value === undefined || value === null || value === '') return true;
          const [relatedKey] = args.constraints as [string];
          const relatedVal = (args.object as Record<string, unknown>)[relatedKey];
          if (relatedVal === undefined || relatedVal === null || relatedVal === '') return true;
          const endMs = new Date(String(value)).getTime();
          const startMs = new Date(String(relatedVal)).getTime();
          if (Number.isNaN(endMs) || Number.isNaN(startMs)) return false;
          return endMs > startMs;
        },
      },
    });
  };
}
