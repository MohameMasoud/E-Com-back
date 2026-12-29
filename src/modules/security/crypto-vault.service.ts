import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import {
  constants,
  createCipheriv,
  createDecipheriv,
  createHash,
  generateKeyPairSync,
  privateDecrypt,
  randomBytes,
} from 'crypto';
import type { AppEnv } from '../../config/env.validation';
import { PrismaService } from '../../database/prisma.service';

export type VaultScope = 'payment' | 'shipping';
export type ValidationStatus = 'UNVERIFIED' | 'VALID' | 'INVALID';

export interface EncryptedEnvelopeInput {
  keyId?: string;
  algorithm?: string;
  encryptedKey?: string;
  iv?: string;
  ciphertext: string;
  authTag?: string;
}

interface StoredAesBlob {
  alg: 'AES-256-GCM';
  iv: string;
  authTag: string;
  ciphertext: string;
  updatedAt: string;
}

export interface VaultMeta {
  hasStoredVault: boolean;
  maskedKeyHints: Record<string, string>;
  validationStatus: ValidationStatus;
  validationMessage: string | null;
  validatedAt: string | null;
}

const DEFAULT_FALLBACK_MASTER_KEY = randomBytes(32);

function decodeBase64Flexible(input: string): Buffer {
  const normalized = input.trim().replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64');
}

function normalizePem(raw: string): string {
  return raw.replace(/\\n/g, '\n').trim();
}

@Injectable()
export class CryptoVaultService {
  private readonly logger = new Logger(CryptoVaultService.name);
  private readonly keyId: string;
  private readonly publicKeyPem: string;
  private readonly privateKeyPem: string;
  private readonly masterKey: Buffer;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {
    const envPublic = this.config.get('VAULT_RSA_PUBLIC_KEY_PEM', { infer: true });
    const envPrivate = this.config.get('VAULT_RSA_PRIVATE_KEY_PEM', { infer: true });

    if (envPublic && envPrivate) {
      this.publicKeyPem = normalizePem(envPublic);
      this.privateKeyPem = normalizePem(envPrivate);
    } else {
      const pair = generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });
      this.publicKeyPem = pair.publicKey;
      this.privateKeyPem = pair.privateKey;
      if (this.config.get('APP_ENV', { infer: true }) === 'production') {
        this.logger.warn(
          'VAULT_RSA_PUBLIC_KEY_PEM / VAULT_RSA_PRIVATE_KEY_PEM not set; using ephemeral RSA keypair for this process.',
        );
      }
    }

    const envKeyId = this.config.get('VAULT_KEY_ID', { infer: true });
    this.keyId =
      envKeyId?.trim() ||
      `rsa-${createHash('sha256').update(this.publicKeyPem).digest('hex').slice(0, 12)}`;

    const envMaster = this.config.get('VAULT_MASTER_KEY', { infer: true })?.trim();
    if (envMaster) {
      if (/^[0-9a-fA-F]{64}$/.test(envMaster)) {
        this.masterKey = Buffer.from(envMaster, 'hex');
      } else {
        this.masterKey = createHash('sha256').update(envMaster, 'utf8').digest();
      }
    } else {
      this.masterKey = DEFAULT_FALLBACK_MASTER_KEY;
      if (this.config.get('APP_ENV', { infer: true }) === 'production') {
        this.logger.warn(
          'VAULT_MASTER_KEY not set; using ephemeral AES-256-GCM key. Stored encrypted credentials will not persist across restarts.',
        );
      }
    }
  }

  getPublicKey(): { keyId: string; publicKeyPem: string; algorithm: 'RSA-OAEP-256' } {
    return {
      keyId: this.keyId,
      publicKeyPem: this.publicKeyPem,
      algorithm: 'RSA-OAEP-256',
    };
  }

  maskSecret(value: string): string {
    const trimmed = value.trim();
    if (!trimmed) return '';
    if (trimmed.length <= 6) {
      return '•'.repeat(Math.max(4, trimmed.length));
    }
    const prefix = trimmed.slice(0, 4);
    const suffix = trimmed.slice(-4);
    return `${prefix}${'•'.repeat(Math.min(10, Math.max(4, trimmed.length - 8)))}${suffix}`;
  }

  maskCredentialsMap(credentials: Record<string, string>): Record<string, string> {
    const masked: Record<string, string> = {};
    for (const [key, value] of Object.entries(credentials)) {
      if (typeof value === 'string' && value.trim().length > 0) {
        masked[key] = this.maskSecret(value);
      }
    }
    return masked;
  }

  decryptEnvelope(envelope: EncryptedEnvelopeInput | string): Record<string, string> {
    let parsedEnvelope: EncryptedEnvelopeInput;

    if (typeof envelope === 'string') {
      const trimmed = envelope.trim();
      if (!trimmed) {
        throw new BadRequestException('encryptedEnvelope cannot be empty');
      }
      if (trimmed.startsWith('{')) {
        try {
          parsedEnvelope = JSON.parse(trimmed) as EncryptedEnvelopeInput;
        } catch {
          throw new BadRequestException('Invalid encryptedEnvelope JSON');
        }
      } else {
        parsedEnvelope = { ciphertext: trimmed };
      }
    } else if (envelope && typeof envelope === 'object') {
      parsedEnvelope = envelope;
    } else {
      throw new BadRequestException('encryptedEnvelope is required');
    }

    if (parsedEnvelope.keyId && parsedEnvelope.keyId !== this.keyId) {
      throw new BadRequestException('Encryption keyId mismatch; please refresh the server public key');
    }

    if (!parsedEnvelope.ciphertext || typeof parsedEnvelope.ciphertext !== 'string') {
      throw new BadRequestException('encryptedEnvelope.ciphertext is required');
    }

    let plaintextBuffer: Buffer;
    try {
      if (parsedEnvelope.encryptedKey && parsedEnvelope.iv) {
        // Hybrid RSA-OAEP-256 + AES-256-GCM envelope
        const wrappedKey = decodeBase64Flexible(parsedEnvelope.encryptedKey);
        const aesKey = privateDecrypt(
          {
            key: this.privateKeyPem,
            padding: constants.RSA_PKCS1_OAEP_PADDING,
            oaepHash: 'sha256',
          },
          wrappedKey,
        );
        if (aesKey.length !== 32) {
          throw new BadRequestException('Unwrapped AES key must be 256 bits (32 bytes)');
        }

        const iv = decodeBase64Flexible(parsedEnvelope.iv);
        const rawCipher = decodeBase64Flexible(parsedEnvelope.ciphertext);
        let cipherBody: Buffer;
        let authTag: Buffer;

        if (parsedEnvelope.authTag) {
          cipherBody = rawCipher;
          authTag = decodeBase64Flexible(parsedEnvelope.authTag);
        } else {
          if (rawCipher.length < 16) {
            throw new BadRequestException('Invalid AES-GCM ciphertext length');
          }
          cipherBody = rawCipher.subarray(0, rawCipher.length - 16);
          authTag = rawCipher.subarray(rawCipher.length - 16);
        }

        const decipher = createDecipheriv('aes-256-gcm', aesKey, iv);
        decipher.setAuthTag(authTag);
        plaintextBuffer = Buffer.concat([decipher.update(cipherBody), decipher.final()]);
      } else {
        // Direct RSA-OAEP-256 envelope
        const cipherBytes = decodeBase64Flexible(parsedEnvelope.ciphertext);
        plaintextBuffer = privateDecrypt(
          {
            key: this.privateKeyPem,
            padding: constants.RSA_PKCS1_OAEP_PADDING,
            oaepHash: 'sha256',
          },
          cipherBytes,
        );
      }
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      throw new BadRequestException('Failed to decrypt encryptedEnvelope with server RSA private key');
    }

    let decoded: unknown;
    try {
      decoded = JSON.parse(plaintextBuffer.toString('utf8'));
    } catch {
      throw new BadRequestException('Decrypted credential payload must be valid JSON');
    }

    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
      throw new BadRequestException('Decrypted credential payload must be a JSON object');
    }

    const sanitized: Record<string, string> = {};
    for (const [k, v] of Object.entries(decoded as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        sanitized[k.trim()] = v.trim();
      }
    }

    if (Object.keys(sanitized).length === 0) {
      throw new BadRequestException('Decrypted credential payload contained no valid string fields');
    }

    return sanitized;
  }

  private encryptForStorage(payload: Record<string, string>): StoredAesBlob {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.masterKey, iv);
    const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return {
      alg: 'AES-256-GCM',
      iv: iv.toString('base64'),
      authTag: authTag.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      updatedAt: new Date().toISOString(),
    };
  }

  private decryptFromStorage(blob: StoredAesBlob): Record<string, string> {
    const iv = Buffer.from(blob.iv, 'base64');
    const authTag = Buffer.from(blob.authTag, 'base64');
    const ciphertext = Buffer.from(blob.ciphertext, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', this.masterKey, iv);
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(plaintext.toString('utf8')) as Record<string, string>;
  }

  private vaultSettingKey(scope: VaultScope, key: string): string {
    return `vault_${scope}_${key.trim().toLowerCase()}`;
  }

  private metaSettingKey(scope: VaultScope, key: string): string {
    return `meta_${scope}_${key.trim().toLowerCase()}`;
  }

  async saveEncryptedCredentials(
    scope: VaultScope,
    key: string,
    credentials: Record<string, string>,
  ): Promise<VaultMeta> {
    const encryptedBlob = this.encryptForStorage(credentials);
    const maskedKeyHints = this.maskCredentialsMap(credentials);
    const vaultKey = this.vaultSettingKey(scope, key);
    const metaKey = this.metaSettingKey(scope, key);

    const meta: VaultMeta = {
      hasStoredVault: true,
      maskedKeyHints,
      validationStatus: 'UNVERIFIED',
      validationMessage: null,
      validatedAt: null,
    };

    await this.prisma.$transaction([
      this.prisma.storeSetting.upsert({
        where: { key: vaultKey },
        update: {
          value: encryptedBlob as unknown as Prisma.InputJsonValue,
          isPublic: false,
          description: `AES-256-GCM encrypted ${scope} credentials for ${key}`,
        },
        create: {
          key: vaultKey,
          value: encryptedBlob as unknown as Prisma.InputJsonValue,
          isPublic: false,
          description: `AES-256-GCM encrypted ${scope} credentials for ${key}`,
        },
      }),
      this.prisma.storeSetting.upsert({
        where: { key: metaKey },
        update: {
          value: meta as unknown as Prisma.InputJsonValue,
          isPublic: false,
          description: `Non-secret masked hints and validation state for ${scope} ${key}`,
        },
        create: {
          key: metaKey,
          value: meta as unknown as Prisma.InputJsonValue,
          isPublic: false,
          description: `Non-secret masked hints and validation state for ${scope} ${key}`,
        },
      }),
    ]);

    return meta;
  }

  async getDecryptedCredentials(
    scope: VaultScope,
    key: string,
  ): Promise<Record<string, string> | null> {
    const row = await this.prisma.storeSetting.findUnique({
      where: { key: this.vaultSettingKey(scope, key) },
      select: { value: true },
    });
    if (!row?.value || typeof row.value !== 'object') {
      return null;
    }
    try {
      return this.decryptFromStorage(row.value as unknown as StoredAesBlob);
    } catch {
      this.logger.warn(`Failed to decrypt stored ${scope} credentials for "${key}"`);
      return null;
    }
  }

  async getVaultMeta(scope: VaultScope, key: string): Promise<VaultMeta> {
    const [metaRow, vaultRow] = await Promise.all([
      this.prisma.storeSetting.findUnique({
        where: { key: this.metaSettingKey(scope, key) },
        select: { value: true },
      }),
      this.prisma.storeSetting.findUnique({
        where: { key: this.vaultSettingKey(scope, key) },
        select: { key: true },
      }),
    ]);

    const raw = (metaRow?.value ?? {}) as Partial<VaultMeta>;
    const validationStatus: ValidationStatus =
      raw.validationStatus === 'VALID' || raw.validationStatus === 'INVALID'
        ? raw.validationStatus
        : 'UNVERIFIED';

    return {
      hasStoredVault: Boolean(vaultRow),
      maskedKeyHints:
        raw.maskedKeyHints && typeof raw.maskedKeyHints === 'object' ? raw.maskedKeyHints : {},
      validationStatus,
      validationMessage: typeof raw.validationMessage === 'string' ? raw.validationMessage : null,
      validatedAt: typeof raw.validatedAt === 'string' ? raw.validatedAt : null,
    };
  }

  async setValidationMeta(
    scope: VaultScope,
    key: string,
    update: {
      validationStatus: ValidationStatus;
      validationMessage: string | null;
      maskedKeyHints?: Record<string, string>;
    },
  ): Promise<VaultMeta> {
    const current = await this.getVaultMeta(scope, key);
    const next: VaultMeta = {
      hasStoredVault: current.hasStoredVault,
      maskedKeyHints: update.maskedKeyHints ?? current.maskedKeyHints,
      validationStatus: update.validationStatus,
      validationMessage: update.validationMessage,
      validatedAt: new Date().toISOString(),
    };

    await this.prisma.storeSetting.upsert({
      where: { key: this.metaSettingKey(scope, key) },
      update: {
        value: next as unknown as Prisma.InputJsonValue,
        isPublic: false,
      },
      create: {
        key: this.metaSettingKey(scope, key),
        value: next as unknown as Prisma.InputJsonValue,
        isPublic: false,
        description: `Non-secret masked hints and validation state for ${scope} ${key}`,
      },
    });

    return next;
  }
}
