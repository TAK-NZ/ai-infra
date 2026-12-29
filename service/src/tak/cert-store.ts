import {
  CreateSecretCommand,
  GetSecretValueCommand,
  PutSecretValueCommand,
  ResourceNotFoundException,
  type SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager';

export interface StoredCredentials {
  /** Client certificate, PEM */
  cert: string;
  /** Private key, PEM */
  key: string;
  /** CA chain, PEM, in `ca0..caN` order */
  ca: string[];
  /** ISO time the certificate expires */
  notAfter: string;
  enrolledAt: string;
  /** The `clientUid` the certificate was enrolled with. Absent in certificates stored before it was recorded. */
  clientUid?: string | undefined;
}

export interface CertStore {
  load(): Promise<StoredCredentials | undefined>;
  save(credentials: StoredCredentials): Promise<void>;
}

export interface PasswordSource {
  get(): Promise<string>;
}

type SecretsClient = Pick<SecretsManagerClient, 'send'>;

function isNotFound(error: unknown): boolean {
  return error instanceof ResourceNotFoundException || (error as { name?: string } | undefined)?.name === 'ResourceNotFoundException';
}

/** Certificate, key and chain as one JSON secret. The first save creates the secret with the KMS key. */
export class SecretsManagerCertStore implements CertStore {
  constructor(
    private readonly client: SecretsClient,
    private readonly secretName: string,
    private readonly kmsKeyId: string | undefined,
  ) {}

  async load(): Promise<StoredCredentials | undefined> {
    let secret: string | undefined;
    try {
      const response = await this.client.send(new GetSecretValueCommand({ SecretId: this.secretName }));
      secret = response.SecretString;
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
    if (!secret) return undefined;
    const parsed = JSON.parse(secret) as Partial<StoredCredentials>;
    if (typeof parsed.cert !== 'string' || typeof parsed.key !== 'string' || !Array.isArray(parsed.ca)) return undefined;
    return {
      cert: parsed.cert,
      key: parsed.key,
      ca: parsed.ca.map(String),
      notAfter: String(parsed.notAfter ?? ''),
      enrolledAt: String(parsed.enrolledAt ?? ''),
      ...(typeof parsed.clientUid === 'string' && parsed.clientUid !== '' ? { clientUid: parsed.clientUid } : {}),
    };
  }

  async save(credentials: StoredCredentials): Promise<void> {
    const SecretString = JSON.stringify(credentials);
    try {
      await this.client.send(new PutSecretValueCommand({ SecretId: this.secretName, SecretString }));
    } catch (error) {
      if (!isNotFound(error)) throw error;
      await this.client.send(
        new CreateSecretCommand({
          Name: this.secretName,
          SecretString,
          ...(this.kmsKeyId ? { KmsKeyId: this.kmsKeyId } : {}),
        }),
      );
    }
  }
}

/** The account password the provisioner stored as the plain secret string */
export class SecretsManagerPasswordSource implements PasswordSource {
  constructor(
    private readonly client: SecretsClient,
    private readonly secretName: string,
  ) {}

  async get(): Promise<string> {
    const response = await this.client.send(new GetSecretValueCommand({ SecretId: this.secretName }));
    if (!response.SecretString) throw new Error(`Secret ${this.secretName} has no value`);
    return response.SecretString;
  }
}
