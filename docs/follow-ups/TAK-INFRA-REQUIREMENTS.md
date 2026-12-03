# Requirements for tak-infra: VPC-internal path to TAK Server

This is a requirement written in the ai-infra repository. No change has been made in tak-infra.

## Why no internal path exists today

| Fact | Where |
|---|---|
| TAK Server ports are admitted only from the NLB security group | `lib/constructs/security-groups.ts` |
| The NLB is internet-facing | `lib/constructs/elb.ts` |
| No Cloud Map name, internal NLB or private zone exists | |

The bot therefore connects to the public service name (`TakServiceName`, for example `ops.demo.tak.nz`) from private subnets through the NAT gateway.

## What tak-infra would need

| Item | Detail |
|---|---|
| An internal name | An internal NLB or a Cloud Map name for the TAK Server tasks |
| Security group rules | Allow the ai-infra bot security group on TCP 8089, 8446 and 8443 |
| Export | The internal host name, so ai-infra can import it |
| Certificate name | The TAK Server certificate must be valid for the internal name, or ai-infra sets `takServer.tlsServerName` |

## What ai-infra needs afterwards

A configuration change only: set `takServer.hostOverride` (and `takServer.tlsServerName` if the certificate name differs). The security group egress rules stay as they are.
