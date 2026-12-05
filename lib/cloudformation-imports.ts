/**
 * CloudFormation import utilities for cross-stack references
 * Following TAK.NZ pattern for importing resources from other stacks
 */

export const BASE_EXPORT_NAMES = {
  VPC_ID: 'VpcId',
  VPC_CIDR_IPV4: 'VpcCidrIpv4',
  SUBNET_PRIVATE_A: 'SubnetPrivateA',
  SUBNET_PRIVATE_B: 'SubnetPrivateB',
  ECS_CLUSTER: 'EcsClusterArn',
  ECS_CLUSTER_NAME: 'EcsClusterName',
  ECR_REPO: 'EcrArtifactsRepoArn',
  KMS_KEY: 'KmsKeyArn',
  S3_ENV_CONFIG: 'S3EnvConfigArn',
} as const;

export const TAK_EXPORT_NAMES = {
  TAK_SERVICE_NAME: 'TakServiceName',
} as const;

/**
 * Exports of the auth-infra stack. AuthentikAiInfraTokenArn is the scoped token of the blueprint
 * tak-aiinfra-setup.yaml. An AuthInfra without it needs provisioner.authentikTokenSecretArn.
 */
export const AUTH_EXPORT_NAMES = {
  AUTHENTIK_URL: 'AuthentikUrl',
  AUTHENTIK_AI_INFRA_TOKEN: 'AuthentikAiInfraTokenArn',
} as const;

export function createBaseImportValue(stackNameComponent: string, exportName: string): string {
  return `TAK-${stackNameComponent}-BaseInfra-${exportName}`;
}

export function createTakImportValue(stackNameComponent: string, exportName: string): string {
  return `TAK-${stackNameComponent}-TakInfra-${exportName}`;
}

export function createAuthImportValue(stackNameComponent: string, exportName: string): string {
  return `TAK-${stackNameComponent}-AuthInfra-${exportName}`;
}
