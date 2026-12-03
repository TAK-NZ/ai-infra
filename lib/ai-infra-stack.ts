import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { StackProps, Fn } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as kms from 'aws-cdk-lib/aws-kms';

import { ContextEnvironmentConfig } from './stack-config';
import { validateEnvType, validateStackName, validateBotConfig } from './utils/validation';
import { createBaseImportValue, BASE_EXPORT_NAMES } from './cloudformation-imports';
import { registerOutputs } from './outputs';

export interface AiInfraStackProps extends StackProps {
  environment: 'prod' | 'dev-test';
  envConfig: ContextEnvironmentConfig;
}

/**
 * Main CDK stack for the TAK AI layer (TAK-GPT bot service).
 *
 * Foundational resources (VPC, ECS cluster, KMS key) are imported from BaseInfra.
 * This first version creates no AWS resources; later changes add the Fargate
 * service, secrets and alarms.
 */
export class AiInfraStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: AiInfraStackProps) {
    super(scope, id, {
      ...props,
      description: 'TAK AI Layer - TAK-GPT bot service',
    });

    // Validate configuration early
    validateEnvType(props.environment);
    validateStackName(props.envConfig.stackName);
    validateBotConfig(props.envConfig);

    const { envConfig } = props;
    const stackNameComponent = envConfig.stackName;
    const region = cdk.Stack.of(this).region;

    // =================
    // IMPORT BASE INFRASTRUCTURE RESOURCES
    // =================

    const vpc = ec2.Vpc.fromVpcAttributes(this, 'VPC', {
      vpcId: Fn.importValue(createBaseImportValue(stackNameComponent, BASE_EXPORT_NAMES.VPC_ID)),
      availabilityZones: [region + 'a', region + 'b'],
      privateSubnetIds: [
        Fn.importValue(createBaseImportValue(stackNameComponent, BASE_EXPORT_NAMES.SUBNET_PRIVATE_A)),
        Fn.importValue(createBaseImportValue(stackNameComponent, BASE_EXPORT_NAMES.SUBNET_PRIVATE_B))
      ],
      vpcCidrBlock: Fn.importValue(createBaseImportValue(stackNameComponent, BASE_EXPORT_NAMES.VPC_CIDR_IPV4))
    });

    // Shared ECS cluster
    const ecsCluster = ecs.Cluster.fromClusterAttributes(this, 'EcsCluster', {
      clusterName: Fn.importValue(createBaseImportValue(stackNameComponent, BASE_EXPORT_NAMES.ECS_CLUSTER_NAME)),
      clusterArn: Fn.importValue(createBaseImportValue(stackNameComponent, BASE_EXPORT_NAMES.ECS_CLUSTER)),
      vpc,
      securityGroups: [],
    });

    // KMS key for secrets encryption
    const kmsKey = kms.Key.fromKeyArn(this, 'KmsKey',
      Fn.importValue(createBaseImportValue(stackNameComponent, BASE_EXPORT_NAMES.KMS_KEY))
    );

    // Referenced by the constructs added in later changes
    void ecsCluster;
    void kmsKey;

    // =================
    // OUTPUTS
    // =================

    registerOutputs({ stack: this, stackName: id });
  }
}
