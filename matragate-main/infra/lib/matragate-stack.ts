import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpUserPoolAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as events from 'aws-cdk-lib/aws-events';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import { Construct } from 'constructs';

export class MatraGateStack extends cdk.Stack {
  public readonly ledgerTable: dynamodb.Table;
  public readonly scanBucket: s3.Bucket;
  public readonly pwaBucket: s3.Bucket;
  public readonly pwaDistribution: cloudfront.Distribution;
  public readonly apiFunction: lambda.Function;
  public readonly pushSenderFunction: lambda.Function;
  public readonly httpApi: apigwv2.HttpApi;
  public readonly killSwitchParam: ssm.StringParameter;
  public readonly safetyAuditRule: events.Rule;
  public readonly policyEvaluationErrorAlarm: cloudwatch.Alarm;
  public readonly userPool: cognito.UserPool;
  public readonly userPoolClient: cognito.UserPoolClient;
  private googleSignInClient?: cognito.CfnUserPoolClient;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // 1. DynamoDB single-table ledger (PAY_PER_REQUEST + PITR + TTL + AWS_MANAGED encryption)
    this.ledgerTable = new dynamodb.Table(this, 'MatraGateLedger', {
      tableName: 'MatraGateLedger',
      partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: {
        pointInTimeRecoveryEnabled: true,
      },
      timeToLiveAttribute: 'ttl',
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // 1b. Parent sign-in (REQ-15): Cognito user pool with email sign-in. API Gateway validates the
    // ID token; the Lambda then checks that the caller is a member of the family in the request.
    this.userPool = new cognito.UserPool(this, 'MatraGateParents', {
      userPoolName: 'MatraGateParents',
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: true } },
      passwordPolicy: {
        minLength: 10,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: true,
      },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    this.userPoolClient = this.userPool.addClient('MatraGatePwaClient', {
      userPoolClientName: 'MatraGatePwa',
      generateSecret: false,
      authFlows: { userPassword: true, userSrp: true },
      preventUserExistenceErrors: true,
      idTokenValidity: cdk.Duration.hours(1),
      refreshTokenValidity: cdk.Duration.days(30),
    });
    // 1c. Optional "Continue with Google" (deploy with -c googleClientId=...). The Google client
    // secret is read from Secrets Manager at deploy time and never appears in the template or git.
    const googleClientId = (this.node.tryGetContext('googleClientId') as string | undefined)?.trim();
    if (googleClientId) {
      const google = new cognito.UserPoolIdentityProviderGoogle(this, 'GoogleSignIn', {
        userPool: this.userPool,
        clientId: googleClientId,
        clientSecretValue: cdk.SecretValue.secretsManager(
          (this.node.tryGetContext('googleClientSecretName') as string | undefined) ??
            'matragate/google-oauth-client-secret',
        ),
        scopes: ['openid', 'email', 'profile'],
        attributeMapping: {
          email: cognito.ProviderAttribute.GOOGLE_EMAIL,
          emailVerified: cognito.ProviderAttribute.GOOGLE_EMAIL_VERIFIED,
          fullname: cognito.ProviderAttribute.GOOGLE_NAME,
        },
      });
      const domainPrefix =
        (this.node.tryGetContext('authDomainPrefix') as string | undefined) ?? `matragate-${cdk.Aws.ACCOUNT_ID}`;
      const domain = this.userPool.addDomain('ParentsSignInDomain', { cognitoDomain: { domainPrefix } });
      const cfnClient = this.userPoolClient.node.defaultChild as cognito.CfnUserPoolClient;
      cfnClient.supportedIdentityProviders = ['COGNITO', 'Google'];
      cfnClient.allowedOAuthFlows = ['code'];
      cfnClient.allowedOAuthFlowsUserPoolClient = true;
      cfnClient.allowedOAuthScopes = ['openid', 'email', 'profile'];
      this.userPoolClient.node.addDependency(google);
      this.googleSignInClient = cfnClient;
      new cdk.CfnOutput(this, 'SignInDomain', {
        value: domain.baseUrl(),
        description: 'Set as VITE_COGNITO_DOMAIN when building the app (enables Continue with Google)',
      });
    }

    cdk.Validations.of(this.userPool).acknowledge({
      id: 'AwsSolutions-COG2',
      reason:
        'Parents sign in at 2 AM to check a dose; MFA is offered as a later opt-in rather than forced. Accounts only hold their own family records.',
    });
    cdk.Validations.of(this.userPool).acknowledge({
      id: 'AwsSolutions-COG8',
      reason:
        'The Plus feature plan is paid per active user; the hackathon stack stays on Essentials with a strong password policy. Revisit before public launch.',
    });
    cdk.Validations.of(this.userPool).acknowledge({
      id: 'AwsSolutions-COG3',
      reason:
        'Cognito threat protection (Plus plan) is a paid feature; the hackathon stack keeps zero idle cost. Revisit before public launch.',
    });

    // 2. Centralized S3 access-log sink bucket (for ScanBucket, PwaBucket, and CloudFront)
    const accessLogsBucket = new s3.Bucket(this, 'AccessLogsBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      encryption: s3.BucketEncryption.S3_MANAGED,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_PREFERRED,
      lifecycleRules: [
        {
          id: 'ExpireAccessLogs30Days',
          enabled: true,
          expiration: cdk.Duration.days(30),
        },
      ],
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    cdk.Validations.of(accessLogsBucket).acknowledge({
      id: 'AwsSolutions-S1',
      reason:
        'AccessLogsBucket is the dedicated S3 and CloudFront server access logging sink; enabling self-logging would cause recursive log amplification.',
    });

    // 3. Private temporary image scan bucket with 1-day lifecycle expiration
    this.scanBucket = new s3.Bucket(this, 'TempScanBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      encryption: s3.BucketEncryption.S3_MANAGED,
      serverAccessLogsBucket: accessLogsBucket,
      serverAccessLogsPrefix: 'scan-bucket-logs/',
      lifecycleRules: [
        {
          id: 'ExpireTempMedicineScans',
          enabled: true,
          expiration: cdk.Duration.days(1),
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(1),
        },
      ],
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // 4. Static PWA S3 bucket + CloudFront distribution (OAC + TLSv1.2 + HTTPS redirect)
    this.pwaBucket = new s3.Bucket(this, 'PwaHostingBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      encryption: s3.BucketEncryption.S3_MANAGED,
      serverAccessLogsBucket: accessLogsBucket,
      serverAccessLogsPrefix: 'pwa-bucket-logs/',
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    this.pwaDistribution = new cloudfront.Distribution(
      this,
      'MatraGatePwaDistribution',
      {
        comment: 'MATRAGATE Mobile-First PWA Distribution',
        defaultRootObject: 'index.html',
        minimumProtocolVersion:
          cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
        enableLogging: true,
        logBucket: accessLogsBucket,
        logFilePrefix: 'cloudfront-logs/',
        defaultBehavior: {
          origin: origins.S3BucketOrigin.withOriginAccessControl(
            this.pwaBucket,
          ),
          viewerProtocolPolicy:
            cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
          compress: true,
        },
        errorResponses: [
          {
            httpStatus: 403,
            responseHttpStatus: 200,
            responsePagePath: '/index.html',
            ttl: cdk.Duration.minutes(5),
          },
          {
            httpStatus: 404,
            responseHttpStatus: 200,
            responsePagePath: '/index.html',
            ttl: cdk.Duration.minutes(5),
          },
        ],
      },
    );

    cdk.Validations.of(this.pwaDistribution).acknowledge(
      {
        id: 'AwsSolutions-CFR1',
        reason:
          'Geo-restriction is intentionally omitted so caregivers and hackathon evaluators across regions can open the public static PWA.',
      },
      {
        id: 'AwsSolutions-CFR2',
        reason:
          'Zero-idle-cost hackathon deployment: AWS WAFv2 WebACL adds fixed monthly cost and lives in us-east-1; CloudFront serves static public PWA assets only, while API Gateway enforces validation and Cedar authorization.',
      },
      {
        id: 'AwsSolutions-CFR4',
        reason:
          'Hackathon distribution uses the default *.cloudfront.net certificate without a custom ACM certificate; minimumProtocolVersion is set to TLS_V1_2_2021 for custom domains.',
      },
      {
        id: '@aws-cdk/aws-cloudfront:minimumProtocolVersionWithoutCertificate',
        reason:
          'Explicitly preserves TLS_V1_2_2021 baseline configuration while serving via default *.cloudfront.net hackathon domain without a custom ACM certificate.',
      },
    );

    // 5. SSM Parameter Store emergency fail-closed kill switch
    this.killSwitchParam = new ssm.StringParameter(this, 'KillSwitchParameter', {
      parameterName: '/matragate/prod/kill-switch',
      stringValue: 'false',
      description:
        'Emergency fail-closed kill switch for MATRAGATE Cedar dose evaluations',
      tier: ssm.ParameterTier.STANDARD,
    });

    // 6. ARM64 Python 3.12 Lambda with explicit least-privilege IAM role + X-Ray active tracing
    const lambdaLogGroup = new logs.LogGroup(this, 'MatraGateApiLogGroup', {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const lambdaRole = new iam.Role(this, 'MatraGateApiLambdaRole', {
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      description:
        'Least-privilege execution role for MATRAGATE ARM64 safety evaluation Lambda',
    });

    lambdaLogGroup.grantWrite(lambdaRole);

    lambdaRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'XRayTracingAccess',
        actions: ['xray:PutTraceSegments', 'xray:PutTelemetryRecords'],
        resources: ['*'],
      }),
    );

    lambdaRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'TextractAndPollyAccess',
        actions: ['textract:DetectDocumentText', 'polly:SynthesizeSpeech'],
        resources: ['*'],
      }),
    );

    lambdaRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'BedrockNovaInferenceAccess',
        actions: [
          'bedrock:InvokeModel',
          'bedrock:InvokeModelWithResponseStream',
          'bedrock:ListInferenceProfiles',
          'bedrock:GetInferenceProfile',
        ],
        resources: [
          'arn:aws:bedrock:*::foundation-model/*',
          `arn:aws:bedrock:${this.region}:${this.account}:inference-profile/*`,
          `arn:aws:bedrock:*:${this.account}:inference-profile/*`,
        ],
      }),
    );

    lambdaRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'EventBridgeSafetyAuditPublish',
        actions: ['events:PutEvents'],
        resources: [
          `arn:aws:events:${this.region}:${this.account}:event-bus/default`,
        ],
      }),
    );

    const distLambdaPath = path.join(__dirname, '../../dist/lambda');
    const fallbackLambdaPath = path.join(__dirname, '../lambda-placeholder');
    const hasDistLambda = fs.existsSync(distLambdaPath);

    this.apiFunction = new lambda.Function(this, 'MatraGateApiFunction', {
      functionName: 'MatraGateApiFunction',
      runtime: lambda.Runtime.PYTHON_3_12,
      architecture: lambda.Architecture.ARM_64,
      handler: hasDistLambda ? 'app.handler' : 'index.handler',
      code: lambda.Code.fromAsset(
        hasDistLambda ? distLambdaPath : fallbackLambdaPath,
      ),
      role: lambdaRole,
      logGroup: lambdaLogGroup,
      memorySize: 1024,
      timeout: cdk.Duration.seconds(30),
      tracing: lambda.Tracing.ACTIVE,
      environment: {
        LEDGER_TABLE_NAME: this.ledgerTable.tableName,
        SCAN_BUCKET_NAME: this.scanBucket.bucketName,
        TEMP_SCAN_BUCKET: this.scanBucket.bucketName,
        KILL_SWITCH_PARAM_NAME: this.killSwitchParam.parameterName,
        SSM_KILL_SWITCH_PARAM: this.killSwitchParam.parameterName,
        EVENT_BUS_NAME: 'default',
        EVENT_SOURCE: 'matragate.safety',
        // Nova models are not served on-demand inside ap-south-1; the APAC
        // inference profile keeps label photos within Asia-Pacific Regions.
        // Cross-Region profiles need the paid plan (the free plan blocks them).
        BEDROCK_MODEL_ID: this.node.tryGetContext('bedrockModelId') ?? 'apac.amazon.nova-lite-v1:0',
        USE_AWS_SSM: 'true',
        USE_AWS_POLLY: 'true',
        USE_AWS_EVENTBRIDGE: 'true',
        MIN_LOCK_SECONDS: '60',
        MATRAGATE_AUTH_REQUIRED: 'true',
        POWERTOOLS_SERVICE_NAME: 'matragate',
        LOG_LEVEL: 'INFO',
      },
    });

    this.ledgerTable.grantReadWriteData(this.apiFunction);
    this.scanBucket.grantReadWrite(this.apiFunction);
    this.killSwitchParam.grantRead(this.apiFunction);

    cdk.Validations.of(this.apiFunction).acknowledge({
      id: 'AwsSolutions-L1',
      reason:
        'Python 3.12 (ARM64) is explicitly mandated by MATRAGATE runtime specs and required for native Strands / cedarpy Linux ARM64 wheel compatibility.',
    });

    cdk.Validations.of(lambdaRole).acknowledge({
      id: 'AwsSolutions-IAM5',
      reason:
        'Wildcard permissions are strictly scoped to AWS actions without resource-level ARNs (X-Ray PutTraceSegments/PutTelemetryRecords, Textract DetectDocumentText, Polly SynthesizeSpeech), Bedrock foundation-model/inference-profile patterns, and ScanBucket object keys.',
    });

    // 6b. Reminder push notifications (REQ-16): EventBridge Scheduler fires a one-time
    // schedule per reminder; the sender Lambda re-reads the reminder and sends Web Push.
    // The VAPID private key is a SecureString the operator creates (never in code):
    //   python3 scripts/generate_vapid_keys.py
    const vapidPrivateKeyParamName = '/matragate/prod/vapid-private-key';
    const vapidSubject: string =
      this.node.tryGetContext('vapidSubject') ?? 'mailto:matragate-alerts@example.invalid';

    const pushLogGroup = new logs.LogGroup(this, 'MatraGatePushSenderLogGroup', {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    const pushRole = new iam.Role(this, 'MatraGatePushSenderRole', {
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      description: 'Least-privilege role for the MATRAGATE reminder push sender',
    });
    pushLogGroup.grantWrite(pushRole);
    pushRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'XRayTracingAccess',
        actions: ['xray:PutTraceSegments', 'xray:PutTelemetryRecords'],
        resources: ['*'],
      }),
    );
    pushRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ReadVapidPrivateKey',
        actions: ['ssm:GetParameter'],
        resources: [
          `arn:aws:ssm:${this.region}:${this.account}:parameter${vapidPrivateKeyParamName}`,
        ],
      }),
    );

    this.pushSenderFunction = new lambda.Function(this, 'MatraGatePushSenderFunction', {
      functionName: 'MatraGatePushSenderFunction',
      runtime: lambda.Runtime.PYTHON_3_12,
      architecture: lambda.Architecture.ARM_64,
      handler: hasDistLambda ? 'push_app.handler' : 'index.handler',
      code: lambda.Code.fromAsset(hasDistLambda ? distLambdaPath : fallbackLambdaPath),
      role: pushRole,
      logGroup: pushLogGroup,
      memorySize: 256,
      timeout: cdk.Duration.seconds(30),
      tracing: lambda.Tracing.ACTIVE,
      environment: {
        LEDGER_TABLE_NAME: this.ledgerTable.tableName,
        VAPID_PRIVATE_KEY_PARAM: vapidPrivateKeyParamName,
        VAPID_SUBJECT: vapidSubject,
        POWERTOOLS_SERVICE_NAME: 'matragate-push',
        LOG_LEVEL: 'INFO',
      },
    });
    this.ledgerTable.grantReadWriteData(this.pushSenderFunction);

    cdk.Validations.of(this.pushSenderFunction).acknowledge({
      id: 'AwsSolutions-L1',
      reason: 'Python 3.12 (ARM64) matches the shared MATRAGATE Lambda bundle.',
    });
    cdk.Validations.of(pushRole).acknowledge({
      id: 'AwsSolutions-IAM5',
      reason:
        'Wildcards are limited to X-Ray actions without resource-level ARNs and the ledger table index grant.',
    });

    const reminderScheduleGroup = new scheduler.CfnScheduleGroup(this, 'ReminderScheduleGroup', {
      name: 'matragate-reminders',
    });
    const schedulerRole = new iam.Role(this, 'ReminderSchedulerRole', {
      assumedBy: new iam.ServicePrincipal('scheduler.amazonaws.com', {
        conditions: { StringEquals: { 'aws:SourceAccount': this.account } },
      }),
      description: 'Lets EventBridge Scheduler invoke only the reminder push sender',
    });
    schedulerRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'InvokePushSenderOnly',
        actions: ['lambda:InvokeFunction'],
        resources: [this.pushSenderFunction.functionArn],
      }),
    );

    this.apiFunction.addEnvironment('REMINDER_SCHEDULE_GROUP', reminderScheduleGroup.name!);
    this.apiFunction.addEnvironment('REMINDER_SENDER_ARN', this.pushSenderFunction.functionArn);
    this.apiFunction.addEnvironment('REMINDER_SCHEDULER_ROLE_ARN', schedulerRole.roleArn);
    lambdaRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ScheduleReminderPushes',
        actions: ['scheduler:CreateSchedule', 'scheduler:DeleteSchedule'],
        resources: [
          `arn:aws:scheduler:${this.region}:${this.account}:schedule/matragate-reminders/*`,
        ],
      }),
    );
    lambdaRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'NotifyPartnerOfLoggedDose',
        actions: ['lambda:InvokeFunction'],
        resources: [this.pushSenderFunction.functionArn],
      }),
    );
    lambdaRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'PassSchedulerRole',
        actions: ['iam:PassRole'],
        resources: [schedulerRole.roleArn],
        conditions: { StringEquals: { 'iam:PassedToService': 'scheduler.amazonaws.com' } },
      }),
    );

    // 7. HTTP API Gateway with CORS, stage access logging, throttling, and all OpenAPI routes
    const apiAccessLogGroup = new logs.LogGroup(
      this,
      'MatraGateHttpApiAccessLogs',
      {
        retention: logs.RetentionDays.TWO_WEEKS,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      },
    );

    this.httpApi = new apigwv2.HttpApi(this, 'MatraGateHttpApi', {
      apiName: 'MatraGateHttpApi',
      description:
        'MATRAGATE fail-closed pediatric medicine double-check REST API',
      createDefaultStage: false,
      corsPreflight: {
        allowHeaders: ['Content-Type', 'Authorization', 'X-Idempotency-Key'],
        allowMethods: [
          apigwv2.CorsHttpMethod.GET,
          apigwv2.CorsHttpMethod.POST,
          apigwv2.CorsHttpMethod.PUT,
          apigwv2.CorsHttpMethod.PATCH,
          apigwv2.CorsHttpMethod.DELETE,
          apigwv2.CorsHttpMethod.OPTIONS,
        ],
        allowOrigins: ['*'],
        maxAge: cdk.Duration.hours(1),
      },
    });

    this.httpApi.addStage('DefaultStage', {
      stageName: '$default',
      autoDeploy: true,
      accessLogSettings: {
        destination: new apigwv2.LogGroupLogDestination(apiAccessLogGroup),
        format: apigateway.AccessLogFormat.jsonWithStandardFields(),
      },
      throttle: {
        burstLimit: 100,
        rateLimit: 50,
      },
    });

    const lambdaIntegration = new HttpLambdaIntegration(
      'MatraGateApiIntegration',
      this.apiFunction,
    );

    const parentAuthorizer = new HttpUserPoolAuthorizer('ParentAuthorizer', this.userPool, {
      userPoolClients: [this.userPoolClient],
    });

    const routeDefinitions: Array<{
      path: string;
      methods: apigwv2.HttpMethod[];
      isPublic?: boolean;
    }> = [
      { path: '/v1/health', methods: [apigwv2.HttpMethod.GET], isPublic: true },
      { path: '/v1/me', methods: [apigwv2.HttpMethod.GET] },
      { path: '/v1/families', methods: [apigwv2.HttpMethod.POST] },
      { path: '/v1/families/{familyId}/invites', methods: [apigwv2.HttpMethod.POST] },
      { path: '/v1/invites/{code}/accept', methods: [apigwv2.HttpMethod.POST] },
      { path: '/v1/families/{familyId}/push-subscriptions', methods: [apigwv2.HttpMethod.POST] },
      {
        path: '/v1/families/{familyId}/push-subscriptions/{subscriptionId}',
        methods: [apigwv2.HttpMethod.DELETE],
      },
      {
        path: '/v1/families/{familyId}/children',
        methods: [apigwv2.HttpMethod.GET],
      },
      {
        path: '/v1/families/{familyId}/children/{childId}',
        methods: [apigwv2.HttpMethod.PUT],
      },
      {
        path: '/v1/families/{familyId}/children/{childId}/ledger',
        methods: [apigwv2.HttpMethod.GET],
      },
      {
        path: '/v1/families/{familyId}/cabinet',
        methods: [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST],
      },
      {
        path: '/v1/families/{familyId}/cabinet/{productId}',
        methods: [apigwv2.HttpMethod.PATCH, apigwv2.HttpMethod.DELETE],
      },
      {
        path: '/v1/families/{familyId}/cabinet/scan',
        methods: [apigwv2.HttpMethod.POST],
      },
      {
        path: '/v1/families/{familyId}/children/{childId}/reminders',
        methods: [apigwv2.HttpMethod.POST],
      },
      {
        path: '/v1/families/{familyId}/children/{childId}/reminders/{reminderId}/resolve',
        methods: [apigwv2.HttpMethod.POST],
      },
      { path: '/v1/catalog', methods: [apigwv2.HttpMethod.GET], isPublic: true },
      { path: '/v1/evaluate', methods: [apigwv2.HttpMethod.POST] },
      { path: '/v1/doses/commit', methods: [apigwv2.HttpMethod.POST] },
    ];

    for (const def of routeDefinitions) {
      const routes = this.httpApi.addRoutes({
        path: def.path,
        methods: def.methods,
        integration: lambdaIntegration,
        ...(def.isPublic ? {} : { authorizer: parentAuthorizer }),
      });
      if (def.isPublic) {
        for (const route of routes) {
          cdk.Validations.of(route).acknowledge({
            id: 'AwsSolutions-APIG4',
            reason:
              'Public, read-only, family-agnostic routes (health check and the curated medicine catalog) hold no family data.',
          });
        }
      }
    }

    // 8. EventBridge Rule capturing HighSeverityDoseDenied events to CloudWatch Audit LogGroup
    const auditLogGroup = new logs.LogGroup(this, 'SafetyAuditLogGroup', {
      logGroupName: '/aws/events/matragate-safety-audit',
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    new logs.ResourcePolicy(this, 'SafetyAuditLogGroupPolicy', {
      resourcePolicyName: 'MatraGateSafetyAuditEventBridgePolicy',
      policyStatements: [
        new iam.PolicyStatement({
          sid: 'AllowEventBridgeSafetyAuditLogs',
          principals: [new iam.ServicePrincipal('events.amazonaws.com')],
          actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
          resources: [auditLogGroup.logGroupArn],
        }),
      ],
    });

    const auditLogTarget: events.IRuleTarget = {
      bind: () => ({
        arn: this.formatArn({
          service: 'logs',
          resource: 'log-group',
          arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME,
          resourceName: auditLogGroup.logGroupName,
        }),
        targetResource: auditLogGroup,
      }),
    };

    this.safetyAuditRule = new events.Rule(this, 'HighSeverityDenyAuditRule', {
      ruleName: 'MatraGateHighSeverityDenyAuditRule',
      description:
        'Routes HighSeverityDoseDenied safety audit events to CloudWatch Logs',
      eventPattern: {
        source: ['matragate.safety'],
        detailType: ['HighSeverityDoseDenied'],
      },
      targets: [auditLogTarget],
    });

    // 9. CloudWatch Alarm failing closed (TreatMissingData: BREACHING) on PolicyEvaluationError
    const policyEvalErrorMetric = new cloudwatch.Metric({
      namespace: 'MatraGate/Safety',
      metricName: 'PolicyEvaluationError',
      statistic: 'Sum',
      period: cdk.Duration.minutes(5),
    });

    this.policyEvaluationErrorAlarm = new cloudwatch.Alarm(
      this,
      'PolicyEvaluationErrorAlarm',
      {
        alarmName: 'MatraGatePolicyEvaluationErrorAlarm',
        alarmDescription:
          'Alerts on Cedar/PK policy evaluation failures or missing safety telemetry heartbeat (TreatMissingData=BREACHING)',
        metric: policyEvalErrorMetric,
        threshold: 1,
        evaluationPeriods: 1,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.BREACHING,
      },
    );

    // Where Google sign-in may return to: the hosted web app, the Android app's own link,
    // and (for local testing) the Vite dev server.
    if (this.googleSignInClient) {
      const returnUrls = [
        `https://${this.pwaDistribution.distributionDomainName}/`,
        'com.matragate.app://auth',
        'http://localhost:5173/',
      ];
      this.googleSignInClient.callbackUrLs = returnUrls;
      this.googleSignInClient.logoutUrLs = returnUrls;
    }

    // 10. Stack Outputs
    new cdk.CfnOutput(this, 'HttpApiEndpoint', {
      value: this.httpApi.apiEndpoint,
      description: 'Base URL for MATRAGATE HTTP API Gateway',
    });
    new cdk.CfnOutput(this, 'PwaDistributionDomain', {
      value: `https://${this.pwaDistribution.distributionDomainName}`,
      description: 'CloudFront HTTPS URL for MATRAGATE PWA',
    });
    new cdk.CfnOutput(this, 'PwaBucketName', {
      value: this.pwaBucket.bucketName,
      description: 'Upload the built PWA here: aws s3 sync web/dist s3://<PwaBucketName> --delete',
    });
    new cdk.CfnOutput(this, 'PwaDistributionId', {
      value: this.pwaDistribution.distributionId,
      description: 'Invalidate after each upload: aws cloudfront create-invalidation --paths "/*"',
    });
    new cdk.CfnOutput(this, 'UserPoolId', { value: this.userPool.userPoolId });
    new cdk.CfnOutput(this, 'UserPoolClientId', {
      value: this.userPoolClient.userPoolClientId,
      description: 'Set as VITE_COGNITO_CLIENT_ID when building the PWA',
    });

    new cdk.CfnOutput(this, 'LedgerTableName', {
      value: this.ledgerTable.tableName,
    });
    new cdk.CfnOutput(this, 'ScanBucketName', {
      value: this.scanBucket.bucketName,
    });
    new cdk.CfnOutput(this, 'KillSwitchParameterName', {
      value: this.killSwitchParam.parameterName,
    });
  }
}
