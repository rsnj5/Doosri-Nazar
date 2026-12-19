# Deploying MATRAGATE to your AWS account (Windows)

Everything runs in **ap-south-1 (Mumbai)**. The stack is serverless, so it costs nothing while idle. You pay per use for API calls, Lambda, DynamoDB, Textract, Bedrock (Nova Lite) and Polly.

Before you start:
- **Use the paid plan.** A free-plan account is locked to one Region and blocks Bedrock's cross-Region inference profiles. Upgrade it (on new-style accounts, also activate advanced features at settings.aws.com); remaining credits carry over.
- **Labels are read with Amazon Nova Lite through the APAC inference profile** (`apac.amazon.nova-lite-v1:0`). Nova models are not served on-demand inside ap-south-1, and the APAC profile keeps label photos within Asia-Pacific Regions. To use another model, deploy with `-c bedrockModelId=<model or inference profile ID>`.
- **New accounts may need AWS Support first.** If a Bedrock call returns "Operation not allowed", or the deploy fails with "Your account must be verified before you can add new CloudFront resources", open a free *Account and billing* case asking AWS to enable Bedrock model access and verify the account for CloudFront. Name the exact account ID that will run the app: in an organization, the grant may otherwise go to the management account.

## 1. One-time account setup (AWS console)

1. Create an AWS account at aws.amazon.com and **turn on MFA for the root user**. Finish every step of the sign-up, including the card check.
2. **Billing → Budgets:** create a small monthly cost budget (for example USD 10) with an email alert.
3. **Your own admin login.** You use this instead of the root user for everyday work. In **IAM → Users → Create user**:
   - User name: `matragate-admin`.
   - Tick **Provide user access to the AWS Management Console**, choose **I want to create an IAM user**, and set a password.
   - Permissions: **Attach policies directly** → `AdministratorAccess`. It needs to be this broad because CDK creates IAM roles.
   - Create the user, then open it and turn on **MFA**.
   - Note the **console sign-in URL** shown on the IAM dashboard (`https://<ACCOUNT_ID>.signin.aws.amazon.com/console`).
   - Do **not** create access keys for this user. You won't need any.
4. Sign out, then sign in again with the URL from step 3 as `matragate-admin`.
5. **Amazon Bedrock**: check that the account can call Nova Lite in Mumbai. Open **CloudShell** (bottom left of the console) and run `aws bedrock-runtime converse --region ap-south-1 --model-id apac.amazon.nova-lite-v1:0 --messages '[{"role":"user","content":[{"text":"What is 2 + 2?"}]}]'`. If it answers, label reading will work. If it says "Operation not allowed", see the support note above.

## 2. Install the tools (PowerShell)

```powershell
winget install -e --id Amazon.AWSCLI
winget install -e --id OpenJS.NodeJS.LTS
winget install -e --id Python.Python.3.12
```

Git for Windows (with Git Bash) is already installed if you can push to GitHub. Close and reopen PowerShell after installing, then check the AWS CLI is version **2.32.0 or newer** (`aws login` needs it):

```powershell
aws --version
```

## 3. Sign in from the command line

```powershell
aws login --profile matragate
```

When it asks for a region, type `ap-south-1`. A browser window opens: sign in as `matragate-admin` (the URL from step 1.3) and allow the request. The CLI then gets short-lived credentials that renew themselves; nothing is saved as a key.

CDK may not read this kind of login directly, so add a second profile that hands it the credentials. Run this once:

```powershell
Add-Content "$HOME\.aws\config" "`n[profile matragate-cdk]`nregion = ap-south-1`ncredential_process = aws configure export-credentials --profile matragate --format process`n"
```

Then, in every new PowerShell window you use for this guide:

```powershell
$env:AWS_PROFILE = "matragate-cdk"
aws sts get-caller-identity
```

The last command prints your 12-digit account ID. If a command later says your session expired, run `aws login --profile matragate` again.

## 4. Bootstrap CDK (once per account)

```powershell
cd matragate-main\infra
npm ci
npx cdk bootstrap aws://<ACCOUNT_ID>/ap-south-1
```

## 5. Notification keys (once)

```powershell
cd ..
py -m pip install cryptography
py scripts\generate_vapid_keys.py
```

Keep the public key for step 8. Store the private key only in AWS, never in git or chat:

```powershell
aws ssm put-parameter --region ap-south-1 --type SecureString --name /matragate/prod/vapid-private-key --value "<PRIVATE KEY>"
```

## 6. Package the backend (Git Bash)

Open **Git Bash** in `matragate-main` (this step needs no AWS sign-in):

```bash
bash scripts/package_lambda.sh --install-deps
```

This downloads Linux ARM64 wheels for Lambda into `dist/lambda` (about 125 MB).

## 7. Deploy (PowerShell)

```powershell
cd infra
npx cdk deploy -c vapidSubject=mailto:<your email>
```

Approve the IAM changes when asked. When the deploy finishes, note these outputs:
- `HttpApiEndpoint`
- `UserPoolClientId`
- `PwaBucketName`
- `PwaDistributionId`
- `PwaDistributionDomain`

## 8. Build and upload the app

```powershell
cd ..\web
npm ci
$env:VITE_API_BASE_URL = "<HttpApiEndpoint>"
$env:VITE_COGNITO_CLIENT_ID = "<UserPoolClientId>"
$env:VITE_COGNITO_REGION = "ap-south-1"
$env:VITE_VAPID_PUBLIC_KEY = "<public key from step 5>"
npm run build
aws s3 sync dist s3://<PwaBucketName> --delete
aws cloudfront create-invalidation --distribution-id <PwaDistributionId> --paths "/*"
```

## 9. Try it

1. Open `PwaDistributionDomain` on your phone.
2. Sign up (Cognito emails a code), then tap **Create our family** and **Share with your partner**.
3. Your partner opens the invite link and signs up.
4. Each of you taps **Turn on phone notifications**. On iPhone, first add the app to the Home Screen.
5. Scan real labels. If a scan fails, see the Lambda logs in CloudWatch (`MatraGateApiLogGroup…`). If the log mentions the model ID or access to it, check step 1.5. To try a different Bedrock model that is offered in Mumbai, redeploy with `npx cdk deploy -c vapidSubject=mailto:<your email> -c bedrockModelId=<model ID>`.

Cognito's built-in email sends about 50 emails a day, which is enough for testing.

## Updating and removing

- **After code changes:** repeat step 6 and `npx cdk deploy -c vapidSubject=mailto:<your email>`. Repeat step 8 if `web/` changed.
- **Emergency stop:** set the SSM parameter `/matragate/prod/kill-switch` to `true`. Every dose check is then refused.
- **Remove everything:** `npx cdk destroy`. The Cognito user pool is kept on purpose (parents' accounts); delete it in the console if you really want it gone. Also delete the `vapid-private-key` parameter.
