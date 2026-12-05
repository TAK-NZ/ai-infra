import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const script = join(repo, 'scripts/upload-config.sh');
const demoSeed = join(repo, 'config/examples/demo.bots.yaml');

let dir: string;
let log: string;
let invalidFile: string;

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'upload-config-'));
  log = join(dir, 'aws.log');
  invalidFile = join(dir, 'invalid.yaml');
  writeFileSync(invalidFile, 'bots:\n  - botName: x\n    typo: 1\n');
  // Fake aws: logs its arguments and answers describe-stacks with a bucket ARN
  writeFileSync(
    join(dir, 'aws'),
    `#!/bin/bash\necho "$*" >> "${log}"\nif [ "$1" = "cloudformation" ]; then echo "arn:aws:s3:::fake-config-bucket"; fi\n`,
  );
  chmodSync(join(dir, 'aws'), 0o755);
});

function run(args: string[]): { status: number | null; stdout: string; stderr: string; calls: string[] } {
  if (existsSync(log)) writeFileSync(log, '');
  const result = spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}` },
  });
  const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l.length > 0) : [];
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, calls };
}

describe('upload-config.sh', () => {
  it('--dry-run prints the s3 cp command and makes no aws s3 cp call', () => {
    const result = run(['--dry-run', 'Demo', demoSeed]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /aws s3 cp .* s3:\/\/fake-config-bucket\/ai-infra\/bots\.yaml/);
    assert.match(result.stdout, /--cluster TAK-Demo-BaseInfra \\/);
    assert.match(result.stdout, /--service TAK-Demo-AiInfra-Bot/);
    assert.ok(!result.calls.some((c) => c.startsWith('s3 ')), result.calls.join('\n'));
  });

  it('a normal run calls aws s3 cp to ai-infra/bots.yaml', () => {
    const result = run(['Demo', demoSeed]);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(
      result.calls.includes(`s3 cp ${demoSeed} s3://fake-config-bucket/ai-infra/bots.yaml`),
      result.calls.join('\n'),
    );
  });

  it('an invalid file aborts before any aws call', () => {
    const result = run(['Demo', invalidFile]);
    assert.notEqual(result.status, 0);
    assert.deepEqual(result.calls, []);
    assert.match(result.stderr, /violation/);
  });

  it('prints usage without arguments', () => {
    const result = run([]);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /Usage:/);
  });
});
