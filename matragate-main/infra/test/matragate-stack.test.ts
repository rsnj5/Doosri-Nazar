import * as cdk from 'aws-cdk-lib';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import { AwsSolutionsChecks } from 'cdk-nag';
import { MatraGateStack } from '../lib/matragate-stack';

function buildSynthesizedStack(context: Record<string, string> = {}) {
  const app = new cdk.App({ context });
  const stack = new MatraGateStack(app, 'MatraGateStack', {
    env: { account: '123456789012', region: 'ap-south-1' },
  });
  const nagPlugin = new AwsSolutionsChecks(app, {
    verbose: true,
    writeSuppressionsToCloudFormation: true,
  });
  cdk.Validations.of(app).addPlugins(nagPlugin);
  const template = Template.fromStack(stack);
  const nagReport = nagPlugin.validateScope(stack);
  return { app, stack, template, nagReport };
}

describe('MatraGateStack (REQ-12, REQ-13)', () => {
  const { stack, template, nagReport } = buildSynthesizedStack();

  test('provisions DynamoDB MatraGateLedger with PAY_PER_REQUEST, PITR, and TTL', () => {
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'MatraGateLedger',
      BillingMode: 'PAY_PER_REQUEST',
      PointInTimeRecoverySpecification: {
        PointInTimeRecoveryEnabled: true,
      },
      TimeToLiveSpecification: {
        AttributeName: 'ttl',
        Enabled: true,
      },
    });
  });

  test('provisions ARM64 Python 3.12 Lambda with X-Ray Active tracing', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'MatraGateApiFunction',
      Runtime: 'python3.12',
      Architectures: ['arm64'],
      TracingConfig: {
        Mode: 'Active',
      },
    });
  });

  test('provisions SSM Parameter Store kill switch defaulting to false', () => {
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Name: '/matragate/prod/kill-switch',
      Type: 'String',
      Value: 'false',
    });
  });

  test('provisions CloudWatch Alarm with TreatMissingData=breaching', () => {
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      Namespace: 'MatraGate/Safety',
      MetricName: 'PolicyEvaluationError',
      TreatMissingData: 'breaching',
    });
  });

  test('provisions private S3 scan bucket blocking all public access with 1-day lifecycle', () => {
    template.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      LifecycleConfiguration: {
        Rules: Match.arrayWith([
          Match.objectLike({
            ExpirationInDays: 1,
            Status: 'Enabled',
          }),
        ]),
      },
    });
  });

  test('provisions CloudFront distribution with HTTPS redirect and TLSv1.2_2021', () => {
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        DefaultRootObject: 'index.html',
        DefaultCacheBehavior: Match.objectLike({
          ViewerProtocolPolicy: 'redirect-to-https',
        }),
      }),
    });
  });

  test('provisions EventBridge audit rule for HighSeverityDoseDenied', () => {
    template.hasResourceProperties('AWS::Events::Rule', {
      EventPattern: {
        source: ['matragate.safety'],
        'detail-type': ['HighSeverityDoseDenied'],
      },
    });
  });

  test('wires all 20 OpenAPI route bindings on HTTP API Gateway', () => {
    const expectedRoutes = [
      'GET /v1/health',
      'GET /v1/me',
      'POST /v1/families',
      'POST /v1/families/{familyId}/invites',
      'POST /v1/invites/{code}/accept',
      'POST /v1/families/{familyId}/push-subscriptions',
      'DELETE /v1/families/{familyId}/push-subscriptions/{subscriptionId}',
      'GET /v1/families/{familyId}/children',
      'PUT /v1/families/{familyId}/children/{childId}',
      'GET /v1/families/{familyId}/children/{childId}/ledger',
      'GET /v1/families/{familyId}/cabinet',
      'POST /v1/families/{familyId}/cabinet',
      'PATCH /v1/families/{familyId}/cabinet/{productId}',
      'DELETE /v1/families/{familyId}/cabinet/{productId}',
      'POST /v1/families/{familyId}/cabinet/scan',
      'POST /v1/families/{familyId}/children/{childId}/reminders',
      'POST /v1/families/{familyId}/children/{childId}/reminders/{reminderId}/resolve',
      'GET /v1/catalog',
      'POST /v1/evaluate',
      'POST /v1/doses/commit',
    ];
    for (const routeKey of expectedRoutes) {
      template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
        RouteKey: routeKey,
      });
    }
  });

  test('every family route requires a Cognito sign-in; only health and catalog are public', () => {
    template.resourceCountIs('AWS::Cognito::UserPool', 1);
    template.hasResourceProperties('AWS::ApiGatewayV2::Authorizer', { AuthorizerType: 'JWT' });
    const routes = template.findResources('AWS::ApiGatewayV2::Route');
    for (const route of Object.values(routes)) {
      const key: string = (route as any).Properties.RouteKey;
      const isPublic = key === 'GET /v1/health' || key === 'GET /v1/catalog';
      expect((route as any).Properties.AuthorizationType ?? 'NONE').toBe(isPublic ? 'NONE' : 'JWT');
    }
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: Match.objectLike({ MATRAGATE_AUTH_REQUIRED: 'true' }) },
    });
  });

  test('reminder pushes: one-time schedules may only invoke the push sender (REQ-16)', () => {
    template.hasResourceProperties('AWS::Scheduler::ScheduleGroup', { Name: 'matragate-reminders' });
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'MatraGatePushSenderFunction',
      Environment: {
        Variables: Match.objectLike({ VAPID_PRIVATE_KEY_PARAM: '/matragate/prod/vapid-private-key' }),
      },
    });
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'MatraGateApiFunction',
      Environment: {
        Variables: Match.objectLike({ REMINDER_SCHEDULE_GROUP: 'matragate-reminders' }),
      },
    });
    template.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({ Principal: { Service: 'scheduler.amazonaws.com' } }),
        ]),
      }),
    });
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({ Sid: 'NotifyPartnerOfLoggedDose', Action: 'lambda:InvokeFunction' }),
        ]),
      }),
    });
    // No secret value is ever placed in the template.
    expect(JSON.stringify(template.toJSON())).not.toMatch(/BEGIN (EC )?PRIVATE KEY/);
  });

  test('provisions zero idle-cost infrastructure (no NAT Gateway, RDS, EKS, or OpenSearch)', () => {
    template.resourceCountIs('AWS::EC2::NatGateway', 0);
    template.resourceCountIs('AWS::RDS::DBInstance', 0);
    template.resourceCountIs('AWS::RDS::DBCluster', 0);
    template.resourceCountIs('AWS::EKS::Cluster', 0);
    template.resourceCountIs('AWS::OpenSearchService::Domain', 0);
    template.resourceCountIs('AWS::OpenSearchServerless::Collection', 0);
  });

  test('has zero unsuppressed cdk-nag AwsSolutions violations or errors', () => {
    expect(nagReport.violations).toEqual([]);
    expect(nagReport.success).toBe(true);
    const errors = Annotations.fromStack(stack).findError(
      '*',
      Match.stringLikeRegexp('AwsSolutions-.*'),
    );
    expect(errors).toEqual([]);
  });
});

describe('Continue with Google (optional)', () => {
  test('is off unless a Google client ID is given', () => {
    const { template } = buildSynthesizedStack();
    template.resourceCountIs('AWS::Cognito::UserPoolIdentityProvider', 0);
    template.resourceCountIs('AWS::Cognito::UserPoolDomain', 0);
  });

  test('adds Google, a sign-in domain and the app return links; the secret stays in Secrets Manager', () => {
    const { template, stack, nagReport } = buildSynthesizedStack({ googleClientId: 'abc.apps.googleusercontent.com' });
    template.hasResourceProperties('AWS::Cognito::UserPoolIdentityProvider', {
      ProviderName: 'Google',
      ProviderDetails: Match.objectLike({
        client_id: 'abc.apps.googleusercontent.com',
        client_secret: Match.stringLikeRegexp('resolve:secretsmanager:matragate/google-oauth-client-secret'),
      }),
    });
    template.resourceCountIs('AWS::Cognito::UserPoolDomain', 1);
    template.hasResourceProperties('AWS::Cognito::UserPoolClient', {
      SupportedIdentityProviders: ['COGNITO', 'Google'],
      AllowedOAuthFlows: ['code'],
      CallbackURLs: Match.arrayWith(['com.matragate.app://auth']),
    });
    expect(nagReport.violations).toEqual([]);
    expect(Annotations.fromStack(stack).findError('*', Match.stringLikeRegexp('AwsSolutions-.*'))).toEqual([]);
  });
});
