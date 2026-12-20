# Doosri Nazar (दूसरी नज़र): a second look before every dose

Doosri Nazar checks a child's medicine dose before a parent gives it. The parent photographs the bottle or strip they picked and enters the amount; the app reads the label, checks the dose against the child's weight, age and today's doses, and answers **OK to give** or **Don't give this dose**, in Hindi or English. It never prescribes and never guesses: AI only reads the label, fixed medical rules decide, and the parent stays in charge. For WeMakeDevs × AWS Winter Hacks; serverless in AWS Mumbai (ap-south-1); web and Android.

## Inspiration
2 AM, a feverish child, a half-asleep parent holding a syrup, infant drops and a strip the chemist cut in half. Right bottle? Safe amount? Did the other parent already give a dose at midnight?
- **US:** a young child gets the wrong medicine or dose at home every 8 minutes, over 63,000 children under 6 a year ([Smith et al., Pediatrics 2014](https://www.nationwidechildrens.org/newsroom/news-releases/2014/10/study-shows-medication-is-frequently-unintentionally-given-incorrectly-to-young-children)). 27% were a dose given twice, 18% the wrong amount, 8% an ml/mg mix-up, 8% the wrong medicine; a quarter of the children were under 1.
- **India has no national count:** paediatricians say these errors mostly go unnoticed and unreported ([Indian Pediatrics, 2017](https://indianpediatrics.net/mar2017/mar-246-247.htm)).
- Infant paracetamol drops in India are 100–150 mg/ml; the syrup in the same cupboard is 24 mg/ml, up to 6× weaker. In Tamil Nadu a one-year-old went into acute liver failure after drops were given instead of syrup ([Pediatric Oncall Journal](https://www.pediatriconcall.com/pediatric-journal/view/fulltext-articles/1651/J/0/0/911/0)).
- WHO: half of all preventable harm in healthcare is medication-related ([WHO, 2022](https://who.int/news/item/16-09-2022-who-calls-for-urgent-action-by-countries-for-achieving-medication-without-harm)).

Parents aren't careless; 2 AM is just the worst time to do maths. So we built something that does the maths and shows its working.

## What it does
1. **Photograph and enter the amount** (e.g. 5 ml or half a tablet).
2. **Read the label:** salt and strength are accepted only when two independent readers agree on every salt and its mg. If not, the parent can pick from a list (below).
3. **Check the dose:** mg per kg for the child's weight, the 24-hour total including logged doses, and time since the last dose.
4. **Answer:** green **OK to give** or red **Don't give this dose**, with the reason in plain words.

Around that check:
- **How was this checked?** Every overdose or too-soon refusal shows the maths (e.g. 15 mg × 13 kg = 195 mg vs 500 mg entered) and links the guideline behind each limit.
- **One record for both parents:** a dose logged by one shows on the other's phone with a "Dose logged" notification, so nobody gives it twice.
- **Reminders:** one tap sets a reminder for when the next dose is allowed; the reminder is itself checked, so it can never be an unsafe dose.
- **Photo can't be verified:** a cut strip or blurry photo often hides the salt and mg, so the app doesn't guess: a "Which medicine is this?" list pops up with the closest matches, home medicines first. If the parent is sure a match is theirs, they pick it and the dose is checked as usual, marked "picked from the list".
- **Medicines at home:** a shared cabinet tracks expiry and stock and warns about risky pairs like paracetamol drops next to paracetamol syrup.
- **Hindi or English, never mixed:** every screen and notification in one language; results can be read aloud.
- **Several children** per family, each with their own record, on web and Android.

## How we built it
One CDK stack in Mumbai. Core idea: **AI proposes, rules decide**.
- **App:** React + TypeScript on **CloudFront** from a private **S3** bucket; the Android app wraps the same code with Capacitor.
- **Sign-in and families:** **Amazon Cognito** (email or Google), families, one-time partner invite links (48 h). Every API call checks family membership.
- **API:** **API Gateway** (HTTP API) → Python 3.12 **Lambda** on ARM64, traced with **X-Ray**.
- **Reading the label:** photo goes to a private S3 bucket that deletes it after a day; **Amazon Textract** and **Amazon Bedrock (Nova Lite)** read it in parallel; a medicine counts only if both agree on salt and mg and Nova is ≥70% confident.
- **The maths:** a deterministic Python engine computes mg/kg, the 24-hour total and hours since the last dose with fixed-point decimals. No AI does arithmetic.
- **The decision:** **Cedar** policies decide allow or deny, formally checked with **cedar-policy-symcc** (cvc5 SMT solver): 19 theorems proved, 0 counterexamples. A **Strands** agent can log a dose only through a Cedar-guarded tool, after a fresh check.
- **Shared record:** **DynamoDB** with atomic transactions, so two parents logging at once can't both succeed, and stock drops with each dose.
- **Reminders and voice:** **EventBridge Scheduler** fires reminders as web push or Android notifications; **Amazon Polly** reads results aloud in Hindi or English.
- **Guardrails:** an **SSM** kill switch stops every check at once; high-severity refusals are audited via **EventBridge** with a **CloudWatch** alarm. cdk-nag checks the stack; no NAT, RDS or always-on compute, so idle cost is near zero.

## Safety by design
A checker, not a suggester; it fails closed, pointing to a doctor or pharmacist when in doubt. Not medical advice.

| The app will | The app won't |
|---|---|
| Check the dose the parent already chose | Suggest a medicine or an amount |
| Refuse when the label can't be verified | Trust a brand name alone or guess a strength |
| Show its working and the source of every limit | Use limits not in published guidance |
| Say "not checked, ask a pharmacist" for salts without a rule | Pass a medicine it has no rule for |
| Block doses under 3 months and restricted combinations for under-4s | Override a doctor's instructions |

Rules cover paracetamol and ibuprofen (weight-based limits from [bpac NZ](https://bpac.org.nz/2018/paracetamol.aspx), [Sydney Children's Hospitals Network](https://resources.schn.health.nsw.gov.au/policies/policies/pdf/2008-8006.pdf) and [MSF](https://medicalguidelines.msf.org/viewport/EssDr/english/ibuprofen-oral-16683877.html); dosing intervals per [AFP 2012](https://www.aafp.org/pubs/afp/issues/2012/0301/p518.html)) and cetirizine and levocetirizine (age bands from product labels). Where sources differ, the stricter value wins. Limits are encoded as published; the app is not clinically validated.

## Challenges
- **Cut strips** often show only brand, batch and expiry. We don't trust the brand alone; the parent confirms the composition from the list.
- **One AI reading wasn't enough:** a single model can misread a number on a shiny strip. Requiring Textract and Nova to agree removed that risk, at the cost of refusing more blurry photos.
- **Two parents, one dose:** DynamoDB transactions plus a guard that blocks a second log of the same dose within 60 seconds.
- **Medically sound limits only:** medicines without published rules, like mefenamic acid, are marked "not checked" instead of given a made-up limit.
- **Hindi that is really Hindi:** early screens mixed in English. We rebuilt every screen and notification; a test fails if English leaks into Hindi mode.
- **Trust:** a plain "don't give" wasn't convincing, hence the "How was this checked?" panel.

## Accomplishments
- **Formally verified safety rules:** 19 theorems, 0 counterexamples; an over-limit dose can never be allowed by the policy logic.
- **Complete, deployed product:** sign-in, invites, shared record, cabinet, reminders, push, Hindi and Android in one CDK stack.
- **Answers that explain themselves:** weight, calculation and sources on every overdose or too-soon refusal.
- **Well tested:** 205 Python, 24 web and 14 infrastructure tests, plus one script running spec checks, proofs, CDK synth and builds end to end.

## What we learned
- **Let AI read, not decide:** AI is great at messy labels; safety needs code that is repeatable and provable.
- **Saying no is a feature:** a checker that refuses when unsure beats one that always answers at 2 AM.
- **Showing the working builds trust:** parents accept a refusal when they see the maths and its source.
- **Language is more than translation:** a Hindi-speaking grandmother needs every word, error and notification in Hindi, and a voice that reads it.
- **Serverless fits:** idle most of the day, needed suddenly at night; pay-per-request kept it cheap.

## What's next
- **Clinical review** of rules and wording by paediatricians and pharmacists before wider release.
- **More medicines,** only where published guidance supports them, e.g. common cough and cold syrups.
- **More languages:** Tamil, Bengali, Marathi and more, one language at a time.
- **iPhone app:** the web app works from the Home Screen; a native app would follow Android.
- **Pharmacy partners:** a printed QR on the strip or box so even a cut strip can be verified.

## AI tools we used to build it
Antigravity and Claude Code helped write code, tests and documentation. Every medical limit came from published guidance and was checked by us; no AI decides a dose in the app.

## Built with
AWS CDK v2 · CloudFront · S3 · Cognito · API Gateway · Lambda (Python 3.12, ARM64) · X-Ray · Textract · Bedrock (Nova Lite) · Strands Agents · Cedar · cedar-policy-symcc (cvc5) · DynamoDB · EventBridge Scheduler · Polly · SSM Parameter Store · CloudWatch · React · TypeScript · Vite · Tailwind CSS · Capacitor (Android) · Rust · Python
