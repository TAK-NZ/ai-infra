import * as cdk from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cloudwatch_actions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as sns from 'aws-cdk-lib/aws-sns';
import { Construct } from 'constructs';
import { ContextEnvironmentConfig } from '../stack-config';
import { ALARM } from '../utils/constants';

export interface BotMonitoringProps {
  envConfig: ContextEnvironmentConfig;
  stackNameComponent: string;
}

/**
 * Alarm on the BotsNotReady metric the bot writes as embedded metric format lines.
 * With one task, missing data means the task is down, so it counts as breaching.
 */
export class BotMonitoring extends Construct {
  public readonly alarm: cloudwatch.Alarm;

  constructor(scope: Construct, id: string, props: BotMonitoringProps) {
    super(scope, id);

    const metric = new cloudwatch.Metric({
      namespace: ALARM.NAMESPACE,
      metricName: 'BotsNotReady',
      dimensionsMap: { Environment: props.stackNameComponent },
      statistic: 'Maximum',
      period: cdk.Duration.minutes(1),
    });

    this.alarm = new cloudwatch.Alarm(this, 'BotsNotReadyAlarm', {
      alarmName: `TAK-${props.stackNameComponent}-AiInfra-BotsNotReady`,
      alarmDescription: 'At least one enabled bot is not ready (not connected, or not in its TAK groups), or the bot service reports nothing.',
      metric,
      threshold: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 3,
      datapointsToAlarm: 3,
      treatMissingData: props.envConfig.ecs.desiredCount === 1
        ? cloudwatch.TreatMissingData.BREACHING
        : cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    const topicArn = props.envConfig.monitoring?.alarmTopicArn;
    if (topicArn) {
      this.alarm.addAlarmAction(new cloudwatch_actions.SnsAction(sns.Topic.fromTopicArn(this, 'AlarmTopic', topicArn)));
    }
  }
}
