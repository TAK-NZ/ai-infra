import { randomBytes } from 'node:crypto';
import {
  CreateSecretCommand,
  DescribeSecretCommand,
  GetSecretValueCommand,
  ResourceNotFoundException,
  TagResourceCommand,
  type SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager';

export interface StoredSecret {
  value: string;
  tags: Record<string, string>;
}

export interface SecretStore {
  /** undefined when the secret does not exist */
  get(name: string): Promise<StoredSecret | undefined>;
  create(name: string, value: string, tags: Record<string, string>, kmsKeyId: string | undefined): Promise<void>;
  setTag(name: string, key: string, value: string): Promise<void>;
}

type SecretsClient = Pick<SecretsManagerClient, 'send'>;

function isNotFound(error: unknown): boolean {
  return error instanceof ResourceNotFoundException || (error as { name?: string } | undefined)?.name === 'ResourceNotFoundException';
}

export class SecretsManagerSecretStore implements SecretStore {
  constructor(private readonly client: SecretsClient) {}

  async get(name: string): Promise<StoredSecret | undefined> {
    try {
      const value = await this.client.send(new GetSecretValueCommand({ SecretId: name }));
      const description = await this.client.send(new DescribeSecretCommand({ SecretId: name }));
      const tags: Record<string, string> = {};
      for (const tag of description.Tags ?? []) {
        if (tag.Key !== undefined) tags[tag.Key] = tag.Value ?? '';
      }
      return { value: value.SecretString ?? '', tags };
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
  }

  async create(name: string, value: string, tags: Record<string, string>, kmsKeyId: string | undefined): Promise<void> {
    await this.client.send(
      new CreateSecretCommand({
        Name: name,
        SecretString: value,
        Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
        ...(kmsKeyId ? { KmsKeyId: kmsKeyId } : {}),
      }),
    );
  }

  async setTag(name: string, key: string, value: string): Promise<void> {
    await this.client.send(new TagResourceCommand({ SecretId: name, Tags: [{ Key: key, Value: value }] }));
  }
}

const PASSWORD_LENGTH = 48;
/** 64 symbols, so a random byte masked to 6 bits maps to a symbol without bias */
const PASSWORD_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** 48 random characters from crypto.randomBytes */
export function generatePassword(): string {
  const bytes = randomBytes(PASSWORD_LENGTH);
  let password = '';
  for (const byte of bytes) password += PASSWORD_ALPHABET[byte & 63];
  return password;
}
