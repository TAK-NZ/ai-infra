import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { Construct } from 'constructs';
import { TAK_PORTS } from '../utils/constants';

export interface BotSecurityGroupsProps {
  vpc: ec2.IVpc;
  stackNameComponent: string;
}

/**
 * Security group of the bot task: no ingress, egress limited to the TAK Server ports,
 * HTTPS (AWS APIs) and DNS.
 *
 * TAK Server is reached through its public service name (see docs/DESIGN.md), so the
 * destination is any address; the port restriction is the control.
 */
export class BotSecurityGroups extends Construct {
  public readonly botSecurityGroup: ec2.SecurityGroup;

  constructor(scope: Construct, id: string, props: BotSecurityGroupsProps) {
    super(scope, id);

    this.botSecurityGroup = new ec2.SecurityGroup(this, 'BotSecurityGroup', {
      vpc: props.vpc,
      description: `TAK-${props.stackNameComponent}-AiInfra bot task: no ingress, egress to TAK Server, AWS APIs and DNS only`,
      allowAllOutbound: false,
    });

    const destinations: Array<[string, ec2.IPeer]> = [
      ['IPv4', ec2.Peer.anyIpv4()],
      ['IPv6', ec2.Peer.anyIpv6()],
    ];
    for (const [family, peer] of destinations) {
      this.botSecurityGroup.addEgressRule(peer, ec2.Port.tcp(TAK_PORTS.COT), `TAK Server CoT stream (${family})`);
      this.botSecurityGroup.addEgressRule(peer, ec2.Port.tcp(TAK_PORTS.ENROLLMENT), `TAK Server certificate enrollment (${family})`);
      this.botSecurityGroup.addEgressRule(peer, ec2.Port.tcp(TAK_PORTS.API), `TAK Server API (${family})`);
      this.botSecurityGroup.addEgressRule(peer, ec2.Port.tcp(443), `HTTPS to AWS APIs (${family})`);
      this.botSecurityGroup.addEgressRule(peer, ec2.Port.tcp(53), `DNS over TCP (${family})`);
      this.botSecurityGroup.addEgressRule(peer, ec2.Port.udp(53), `DNS over UDP (${family})`);
    }
  }
}
