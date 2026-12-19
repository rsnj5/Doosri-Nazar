# Deploying MATRAGATE to your AWS account (Windows)

Everything runs in **ap-south-1 (Mumbai)**. The stack is serverless, so it costs nothing while idle. You pay per use for API calls, Lambda, DynamoDB, Textract, Bedrock (Nova Lite) and Polly.

## 1. One-time account setup (AWS console)

1. Create an AWS account at aws.amazon.com and **turn on MFA for the root user**.
2. **Billing → Budgets:** create a small monthly budget (for example USD 10) with an email alert.
3. **IAM Identity Center** (switch the console to ap-south-1, then Enable):
   - Create a user for yourself.
   - Create a permission set with `AdministratorAccess`. It needs to be this broad because CDK creates IAM roles.
   - Assign the user and permission set to your account.
   - Note the **AWS access portal URL** (`https://d-xxxxxxxxxx.awsapps.com/start`).
4. **Amazon Bedrock**, in ap-south-1: check that Amazon **Nova Lite** is available to your account. If a label scan later fails with an access error, request access to Nova Lite under *Model access*.

Do not create long-lived access keys for the root user.

## 2. Install the tools (PowerShell)

```powershell
winget install -e --id Amazon.AWSCLI
winget install -e --id OpenJS.NodeJS.LTS
winget install -e --id Python.Python.3.12
```

Git for Windows (with Git Bash) is already installed if you can push to GitHub. Close and reopen PowerShell after installing.

## 3. Sign in from the command line

```powershell
aws configure sso
```

Answer the prompts:
- **SSO start URL:** your access portal URL.
- **SSO region:** `ap-south-1`.
- **Default client region:** `ap-south-1`.
- **Profile name:** `matragate`.

Then:

```powershell
$env:AWS_PROFILE = "matragate"
aws sts get-caller-identity
```

The last command prints your 12-digit account ID. When the session expires later, run `aws sso login --profile matragate`.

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

Open **Git Bash** in `matragate-main` (the same session needs `AWS_PROFILE` only for later steps):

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
5. Scan real labels. If a scan fails, see the Lambda logs in CloudWatch (`MatraGateApiLogGroup…`).

Cognito's built-in email sends about 50 emails a day, which is enough for testing.

## Updating and removing

- **After code changes:** repeat step 6 and `npx cdk deploy`. Repeat step 8 if `web/` changed.
- **Emergency stop:** set the SSM parameter `/matragate/prod/kill-switch` to `true`. Every dose check is then refused.
- **Remove everything:** `npx cdk destroy`. The Cognito user pool is kept on purpose (parents' accounts); delete it in the console if you really want it gone. Also delete the `vapid-private-key` parameter.
