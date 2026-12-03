import {
  createBaseImportValue,
  createAuthImportValue,
  createTakImportValue,
  BASE_EXPORT_NAMES,
  AUTH_EXPORT_NAMES,
  TAK_EXPORT_NAMES
} from '../../lib/cloudformation-imports';

describe('CloudFormation Imports', () => {
  it('creates base import values', () => {
    expect(createBaseImportValue('Demo', 'VpcId')).toBe('TAK-Demo-BaseInfra-VpcId');
    expect(createBaseImportValue('Prod', 'EcsClusterArn')).toBe('TAK-Prod-BaseInfra-EcsClusterArn');
  });

  it('creates TAK import values', () => {
    expect(createTakImportValue('Demo', 'TakServiceName')).toBe('TAK-Demo-TakInfra-TakServiceName');
  });

  it('creates auth import values', () => {
    expect(createAuthImportValue('Demo', 'AuthentikUrl')).toBe('TAK-Demo-AuthInfra-AuthentikUrl');
  });

  it('defines the base export names', () => {
    expect(BASE_EXPORT_NAMES).toEqual({
      VPC_ID: 'VpcId',
      VPC_CIDR_IPV4: 'VpcCidrIpv4',
      SUBNET_PRIVATE_A: 'SubnetPrivateA',
      SUBNET_PRIVATE_B: 'SubnetPrivateB',
      ECS_CLUSTER: 'EcsClusterArn',
      ECS_CLUSTER_NAME: 'EcsClusterName',
      ECR_REPO: 'EcrArtifactsRepoArn',
      KMS_KEY: 'KmsKeyArn',
      S3_ENV_CONFIG: 'S3EnvConfigArn',
    });
  });

  it('defines the TAK and auth export names', () => {
    expect(TAK_EXPORT_NAMES.TAK_SERVICE_NAME).toBe('TakServiceName');
    expect(AUTH_EXPORT_NAMES.AUTHENTIK_URL).toBe('AuthentikUrl');
    expect(AUTH_EXPORT_NAMES.AUTHENTIK_AI_INFRA_TOKEN).toBe('AuthentikAiInfraTokenArn');
  });
});
