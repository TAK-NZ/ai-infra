/**
 * CDK testing utilities and helpers for AiInfra
 */
import { App } from 'aws-cdk-lib';

export class CDKTestHelper {
  /**
   * Create a test CDK app. Bundling is switched off so tests never run esbuild or Docker.
   */
  static createTestApp(context: Record<string, unknown> = {}): App {
    return new App({
      context: {
        'aws:cdk:bundling-stacks': [],
        ...context,
      },
    });
  }
}

export interface CloudFormationResource {
  Type: string;
  Properties?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface CloudFormationOutput {
  Value: unknown;
  Description?: string;
  Export?: { Name: string };
  [key: string]: unknown;
}

export interface CloudFormationTemplate {
  Resources?: Record<string, CloudFormationResource>;
  Outputs?: Record<string, CloudFormationOutput>;
  Parameters?: Record<string, unknown>;
  [key: string]: unknown;
}

export function getResourceByType(template: CloudFormationTemplate, type: string): CloudFormationResource[] {
  return Object.values(template.Resources || {}).filter((r: CloudFormationResource) => r.Type === type);
}

export function getOutputByName(template: CloudFormationTemplate, name: string): CloudFormationOutput | undefined {
  return template.Outputs?.[name];
}
