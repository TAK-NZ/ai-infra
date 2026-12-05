import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CreateSecretCommand, GetSecretValueCommand, PutSecretValueCommand, ResourceNotFoundException } from '@aws-sdk/client-secrets-manager';
import { SecretsManagerCertStore, SecretsManagerPasswordSource } from '../../src/tak/cert-store.js';

const credentials = { cert: 'C', key: 'K', ca: ['A', 'B'], notAfter: '2030-01-01T00:00:00.000Z', enrolledAt: '2025-01-01T00:00:00.000Z' };
const notFound = () => new ResourceNotFoundException({ message: 'missing', $metadata: {} });

function stubClient(handler: (command: object) => unknown) {
  const commands: object[] = [];
  return {
    commands,
    client: {
      send: async (command: object) => {
        commands.push(command);
        return handler(command);
      },
    },
  };
}

describe('SecretsManagerCertStore', () => {
  it('returns undefined when the secret does not exist', async () => {
    const { client } = stubClient(() => { throw notFound(); });
    assert.equal(await new SecretsManagerCertStore(client as never, 'n', 'kms').load(), undefined);
  });

  it('loads what it saved', async () => {
    const { client } = stubClient(() => ({ SecretString: JSON.stringify(credentials) }));
    assert.deepEqual(await new SecretsManagerCertStore(client as never, 'n', 'kms').load(), credentials);
  });

  it('creates the secret with the KMS key on the first save, then puts values', async () => {
    let exists = false;
    const { client, commands } = stubClient((command) => {
      if (command instanceof PutSecretValueCommand) {
        if (!exists) throw notFound();
        return {};
      }
      exists = true;
      return {};
    });
    const store = new SecretsManagerCertStore(client as never, 'TAK-Demo-AiInfra/bots/cert/svc', 'arn:kms');
    await store.save(credentials);
    await store.save(credentials);
    const create = commands.find((c) => c instanceof CreateSecretCommand) as CreateSecretCommand;
    assert.equal(create.input.Name, 'TAK-Demo-AiInfra/bots/cert/svc');
    assert.equal(create.input.KmsKeyId, 'arn:kms');
    assert.equal(commands.filter((c) => c instanceof CreateSecretCommand).length, 1);
    assert.equal(commands.filter((c) => c instanceof PutSecretValueCommand).length, 2);
  });
});

describe('SecretsManagerPasswordSource', () => {
  it('reads the secret string', async () => {
    const { client, commands } = stubClient(() => ({ SecretString: 'pw' }));
    assert.equal(await new SecretsManagerPasswordSource(client as never, 'p').get(), 'pw');
    assert.ok(commands[0] instanceof GetSecretValueCommand);
  });

  it('fails when the secret is empty', async () => {
    const { client } = stubClient(() => ({}));
    await assert.rejects(new SecretsManagerPasswordSource(client as never, 'p').get(), /no value/);
  });
});
