import assert from 'node:assert/strict';
import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { readEnvironment } from '../src/env.js';
import { isAlive } from '../src/healthcheck.js';

const REQUIRED = { CONFIG_BUCKET: 'b', CONFIG_KEY: 'ai-infra/bots.yaml', SECRET_PREFIX: 'TAK-Demo-AiInfra/bots', TAK_HOST: 'ops.demo.tak.nz', ENVIRONMENT_NAME: 'Demo' };

describe('readEnvironment', () => {
  it('reads the settings and applies the TAK port defaults', () => {
    const env = readEnvironment({ ...REQUIRED, TAK_TLS_SERVER_NAME: 'tak.example', LOG_LEVEL: 'debug' });
    assert.equal(env.takHost, 'ops.demo.tak.nz');
    assert.equal(env.cotPort, 8089);
    assert.equal(env.enrollPort, 8446);
    assert.equal(env.apiPort, 8443);
    assert.equal(env.tlsServerName, 'tak.example');
    assert.equal(env.kmsKeyArn, undefined);
    assert.equal(env.logLevel, 'debug');
  });

  it('names every missing or invalid variable', () => {
    assert.throws(() => readEnvironment({ TAK_COT_PORT: 'abc' }), (error: Error) => {
      for (const name of ['CONFIG_BUCKET', 'CONFIG_KEY', 'SECRET_PREFIX', 'TAK_HOST', 'ENVIRONMENT_NAME', 'TAK_COT_PORT']) assert.match(error.message, new RegExp(name));
      return true;
    });
  });
});

describe('isAlive', () => {
  it('is true for a recent heartbeat file and false for an old or missing one', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'hb-')), 'beat');
    assert.equal(isAlive(file), false);
    writeFileSync(file, 'x');
    assert.equal(isAlive(file), true);
    const old = new Date(Date.now() - 120_000);
    utimesSync(file, old, old);
    assert.equal(isAlive(file), false);
  });
});
