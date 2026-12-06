import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkAllowList, type AllowList } from './allowlist.js';
import { ConfigError, parseConfig } from './load.js';

const USAGE =
  'Usage: validate-cli <file> [--env-config <cdk.json> --profile <name>] [--secret-prefix <prefix>]\n' +
  '  --env-config and --profile check agent and knowledge base ids against context.<profile>.bedrock.\n' +
  '  --secret-prefix defaults to TAK-<context.<profile>.stackName>-AiInfra/bots when a profile is given.';

interface Args {
  file?: string;
  envConfig?: string;
  profile?: string;
  secretPrefix?: string;
}

function parseArgs(argv: string[]): Args | string {
  const args: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--env-config' || arg === '--profile' || arg === '--secret-prefix') {
      const value = argv[++i];
      if (value === undefined) return `${arg} needs a value`;
      if (arg === '--env-config') args.envConfig = value;
      else if (arg === '--profile') args.profile = value;
      else args.secretPrefix = value;
    } else if (arg.startsWith('--')) {
      return `unknown option ${arg}`;
    } else if (args.file === undefined) {
      args.file = arg;
    } else {
      return `unexpected argument ${arg}`;
    }
  }
  if (args.file === undefined) return 'missing <file>';
  if ((args.envConfig === undefined) !== (args.profile === undefined)) {
    return '--env-config and --profile must be given together';
  }
  return args;
}

export interface CliIo {
  out: (line: string) => void;
  err: (line: string) => void;
}

/** Returns the process exit code: 0 valid, 1 violations, 2 usage or read errors */
export function run(argv: string[], io: CliIo): number {
  const args = parseArgs(argv);
  if (typeof args === 'string') {
    io.err(`${args}\n${USAGE}`);
    return 2;
  }

  let allow: AllowList | undefined;
  let derivedPrefix: string | undefined;
  try {
    if (args.envConfig !== undefined && args.profile !== undefined) {
      const cdkJson = JSON.parse(readFileSync(args.envConfig, 'utf8')) as {
        context?: Record<string, { stackName?: string; bedrock?: { region?: string; agentIds?: string[]; agentRuntimeIds?: string[]; knowledgeBaseIds?: string[] } }>;
      };
      const profile = cdkJson.context?.[args.profile];
      if (!profile) {
        io.err(`profile "${args.profile}" not found in ${args.envConfig}`);
        return 2;
      }
      allow = {
        region: profile.bedrock?.region ?? '',
        agentIds: profile.bedrock?.agentIds ?? [],
        agentRuntimeIds: profile.bedrock?.agentRuntimeIds ?? [],
        knowledgeBaseIds: profile.bedrock?.knowledgeBaseIds ?? [],
      };
      if (profile.stackName) derivedPrefix = `TAK-${profile.stackName}-AiInfra/bots`;
    }
  } catch (error) {
    io.err(`cannot read ${args.envConfig}: ${(error as Error).message}`);
    return 2;
  }

  const secretPrefix = args.secretPrefix ?? derivedPrefix;
  if (secretPrefix === undefined) {
    io.err(`--secret-prefix is required unless --env-config and --profile are given\n${USAGE}`);
    return 2;
  }

  let text: string;
  try {
    text = readFileSync(args.file!, 'utf8');
  } catch (error) {
    io.err(`cannot read ${args.file}: ${(error as Error).message}`);
    return 2;
  }

  let violations: string[];
  try {
    const config = parseConfig(text, { secretPrefix });
    violations = allow ? checkAllowList(config, allow) : [];
    if (violations.length === 0) {
      const enabled = config.bots.filter((b) => b.enabled).length;
      io.out(`${args.file}: valid, ${config.bots.length} bot(s), ${enabled} enabled`);
      return 0;
    }
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    violations = error.violations;
  }

  io.err(`${args.file}: ${violations.length} violation(s)`);
  for (const violation of violations) io.err(`  - ${violation}`);
  return 1;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = run(process.argv.slice(2), {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  });
}
