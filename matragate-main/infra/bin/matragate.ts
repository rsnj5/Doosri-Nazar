#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { AwsSolutionsChecks } from 'cdk-nag';
import { MatraGateStack } from '../lib/matragate-stack';

const app = new cdk.App();

new MatraGateStack(app, 'MatraGateStack', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? 'ap-south-1',
  },
  description:
    'MATRAGATE single-stack serverless safety double-check architecture in ap-south-1 (zero idle cost)',
});

cdk.Validations.of(app).addPlugins(
  new AwsSolutionsChecks(app, {
    verbose: true,
    writeSuppressionsToCloudFormation: true,
  }),
);
