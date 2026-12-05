import * as cdk from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cloudwatch_actions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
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
 *
 * The alarm notifies an SNS topic. The stack creates the topic, unless monitoring.alarmTopicArn
 * names an existing one. monitoring.alarmEmail subscribes an address to the created topic.
 */
export class BotMonitoring extends Construct {
  public readonly alarm: cloudwatch.Alarm;
  /** The topic the alarm notifies: the created one, or the one named by monitoring.alarmTopicArn */
  public readonly topic: sns.ITopic;
  /** True when this stack created the topic */
  public readonly createdTopic: boolean;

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

    const existingTopicArn = props.envConfig.monitoring?.alarmTopicArn;
    if (existingTopicArn) {
      this.topic = sns.Topic.fromTopicArn(this, 'AlarmTopic', existingTopicArn);
      this.createdTopic = false;
    } else {
      const topic = new sns.Topic(this, 'AlarmTopic', {
        topicName: `TAK-${props.stackNameComponent}-AiInfra-Alarms`,
        displayName: `TAK.NZ ${props.stackNameComponent} AI bot alarms`,
        enforceSSL: true,
      });
      // CloudWatch alarms need an explicit statement to publish. SnsAction does not add one.
      topic.addToResourcePolicy(new iam.PolicyStatement({
        sid: 'AllowCloudWatchAlarms',
        actions: ['sns:Publish'],
        principals: [new iam.ServicePrincipal('cloudwatch.amazonaws.com')],
        resources: [topic.topicArn],
        conditions: {
          StringEquals: { 'aws:SourceAccount': cdk.Stack.of(this).account },
          ArnLike: { 'aws:SourceArn': `arn:${cdk.Stack.of(this).partition}:cloudwatch:${cdk.Stack.of(this).region}:${cdk.Stack.of(this).account}:alarm:*` },
        },
      }));
      const email = props.envConfig.monitoring?.alarmEmail;
      if (email) {
        topic.addSubscription(new subscriptions.EmailSubscription(email));
      }
      this.topic = topic;
      this.createdTopic = true;
    }

    // Tell the operator when the bot is back as well
    this.alarm.addAlarmAction(new cloudwatch_actions.SnsAction(this.topic));
    this.alarm.addOkAction(new cloudwatch_actions.SnsAction(this.topic));
  }
}
