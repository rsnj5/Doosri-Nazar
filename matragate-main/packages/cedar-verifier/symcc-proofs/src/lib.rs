use cedar_policy::{Authorizer, Decision, PolicySet, RequestEnv, Schema};
use cedar_policy_symcc::{
    solver::LocalSolver, CedarSymCompiler, CompiledPolicy, CompiledPolicySet, CompiledSchema,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::str::FromStr;

pub const SCHEMA_REL_PATH: &str = "../../../specs/contracts/matragate.cedarschema";
pub const POLICIES_REL_PATH: &str = "../cedar_verifier/policies.cedar";
pub const REPORT_REL_PATH: &str = "../proof-report.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TheoremProofResult {
    pub id: String,
    pub requirement: String,
    pub description: String,
    pub request_envs: Vec<String>,
    pub counterexamples: usize,
    pub proved: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProofReport {
    pub verified: bool,
    pub solver: String,
    pub policy_sha256: String,
    pub schema_sha256: String,
    pub theorems: Vec<TheoremProofResult>,
}

pub fn repo_paths() -> (PathBuf, PathBuf, PathBuf) {
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    let schema_path = manifest_dir.join(SCHEMA_REL_PATH);
    let policies_path = manifest_dir.join(POLICIES_REL_PATH);
    let report_path = manifest_dir.join(REPORT_REL_PATH);
    (schema_path, policies_path, report_path)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

pub fn detect_cvc5_version() -> String {
    let bin = std::env::var("CVC5").unwrap_or_else(|_| "cvc5".to_string());
    match Command::new(&bin).arg("--version").output() {
        Ok(out) if out.status.success() => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            stdout
                .lines()
                .next()
                .unwrap_or("cvc5")
                .trim()
                .to_string()
        }
        _ => "cvc5".to_string(),
    }
}

pub fn load_schema_and_policies() -> Result<(Schema, String, PolicySet, String), String> {
    let (schema_path, policies_path, _) = repo_paths();
    let schema_src = std::fs::read_to_string(&schema_path)
        .map_err(|e| format!("Failed reading schema {}: {e}", schema_path.display()))?;
    let policies_src = std::fs::read_to_string(&policies_path)
        .map_err(|e| format!("Failed reading policies {}: {e}", policies_path.display()))?;

    let (schema, warnings) = Schema::from_cedarschema_str(&schema_src)
        .map_err(|e| format!("Schema parse error: {e}"))?;
    for w in warnings {
        eprintln!("Schema warning: {w}");
    }

    let policy_set =
        PolicySet::from_str(&policies_src).map_err(|e| format!("PolicySet parse error: {e}"))?;

    Ok((
        schema,
        sha256_hex(schema_src.as_bytes()),
        policy_set,
        sha256_hex(policies_src.as_bytes()),
    ))
}

pub fn new_compiler() -> Result<CedarSymCompiler<LocalSolver>, String> {
    let solver = LocalSolver::cvc5().map_err(|e| format!("Failed spawning cvc5: {e}"))?;
    CedarSymCompiler::new(solver).map_err(|e| format!("Failed creating CedarSymCompiler: {e}"))
}

fn env_label(req_env: &RequestEnv) -> String {
    format!(
        "({} -> {} -> {})",
        req_env.principal(),
        req_env.action(),
        req_env.resource()
    )
}

pub async fn prove_unsafe_condition_disjoint(
    compiler: &mut CedarSymCompiler<LocalSolver>,
    schema: &Schema,
    compiled_schema: &CompiledSchema,
    policy_set: &PolicySet,
    id: &str,
    requirement: &str,
    description: &str,
    unsafe_when_expr: &str,
) -> Result<TheoremProofResult, String> {
    let unsafe_policy_src = format!(
        r#"
@id("{id}_unsafe_spec")
permit(
  principal is MatraGate::Caregiver,
  action in [MatraGate::Action::"ApproveDose", MatraGate::Action::"CommitDose"],
  resource is MatraGate::ChildProfile
) when {{
  {unsafe_when_expr}
}};
"#
    );
    let unsafe_pset = PolicySet::from_str(&unsafe_policy_src)
        .map_err(|e| format!("Unsafe spec policy parse error for {id}: {e}"))?;

    let req_envs: Vec<RequestEnv> = schema.request_envs().collect();
    if req_envs.is_empty() {
        return Err("Schema defines zero RequestEnvs".to_string());
    }

    let mut checked_envs = Vec::with_capacity(req_envs.len());
    for req_env in &req_envs {
        let compiled_policies = CompiledPolicySet::compile(policy_set, req_env, compiled_schema)
            .map_err(|e| format!("Compile policy_set failed in {id}: {e}"))?;
        let compiled_unsafe = CompiledPolicySet::compile(&unsafe_pset, req_env, compiled_schema)
            .map_err(|e| format!("Compile unsafe_pset failed in {id}: {e}"))?;

        let disjoint = compiler
            .check_disjoint_opt(&compiled_policies, &compiled_unsafe)
            .await
            .map_err(|e| format!("SMT check_disjoint_opt failed for {id} on {}: {e}", env_label(req_env)))?;

        if !disjoint {
            let cex = compiler
                .check_disjoint_with_counterexample_opt(&compiled_policies, &compiled_unsafe)
                .await
                .map_err(|e| format!("Counterexample query failed for {id}: {e}"))?;
            return Err(format!(
                "Theorem {id} FALSIFIED in {}: unsafe condition was permitted! cex={cex:?}",
                env_label(req_env)
            ));
        }
        checked_envs.push(env_label(req_env));
    }

    Ok(TheoremProofResult {
        id: id.to_string(),
        requirement: requirement.to_string(),
        description: description.to_string(),
        request_envs: checked_envs,
        counterexamples: 0,
        proved: true,
    })
}

pub async fn prove_policy_non_vacuous(
    compiler: &mut CedarSymCompiler<LocalSolver>,
    schema: &Schema,
    compiled_schema: &CompiledSchema,
    policy_set: &PolicySet,
) -> Result<TheoremProofResult, String> {
    let req_envs: Vec<RequestEnv> = schema.request_envs().collect();
    if req_envs.is_empty() {
        return Err("Schema defines zero RequestEnvs".to_string());
    }

    let authorizer = Authorizer::new();
    let mut checked_envs = Vec::with_capacity(req_envs.len());

    for req_env in &req_envs {
        let compiled_policies = CompiledPolicySet::compile(policy_set, req_env, compiled_schema)
            .map_err(|e| format!("Compile policy_set failed in T7: {e}"))?;

        let cex_opt = compiler
            .check_always_denies_with_counterexample_opt(&compiled_policies)
            .await
            .map_err(|e| format!("SMT check_always_denies_with_counterexample_opt failed: {e}"))?;

        let cex = cex_opt.ok_or_else(|| {
            format!(
                "Theorem T7_policy_non_vacuous FAILED in {}: policy set always denies!",
                env_label(req_env)
            )
        })?;

        let response = authorizer.is_authorized(&cex.request, policy_set, &cex.entities);
        if response.decision() != Decision::Allow {
            return Err(format!(
                "Theorem T7_policy_non_vacuous FAILED in {}: counterexample evaluated to {:?} instead of Allow",
                env_label(req_env),
                response.decision()
            ));
        }
        checked_envs.push(env_label(req_env));
    }

    Ok(TheoremProofResult {
        id: "T7_policy_non_vacuous".to_string(),
        requirement: "REQ-05.3".to_string(),
        description: "At least one well-formed safe request evaluates to ALLOW across ApproveDose and CommitDose".to_string(),
        request_envs: checked_envs,
        counterexamples: 0,
        proved: true,
    })
}

pub async fn prove_policies_never_error(
    compiler: &mut CedarSymCompiler<LocalSolver>,
    schema: &Schema,
    compiled_schema: &CompiledSchema,
    policy_set: &PolicySet,
) -> Result<TheoremProofResult, String> {
    let req_envs: Vec<RequestEnv> = schema.request_envs().collect();
    if req_envs.is_empty() {
        return Err("Schema defines zero RequestEnvs".to_string());
    }

    let mut checked_envs = Vec::with_capacity(req_envs.len());
    for req_env in &req_envs {
        for policy in policy_set.policies() {
            let compiled = CompiledPolicy::compile(policy, req_env, compiled_schema).map_err(|e| {
                format!(
                    "Compile single policy {:?} failed in {}: {e}",
                    policy.id(),
                    env_label(req_env)
                )
            })?;
            let never_errors = compiler
                .check_never_errors_opt(&compiled)
                .await
                .map_err(|e| {
                    format!(
                        "SMT check_never_errors_opt failed for {:?} in {}: {e}",
                        policy.id(),
                        env_label(req_env)
                    )
                })?;
            if !never_errors {
                return Err(format!(
                    "Theorem T9_policies_never_error FAILED for {:?} in {}",
                    policy.id(),
                    env_label(req_env)
                ));
            }
        }
        checked_envs.push(env_label(req_env));
    }

    Ok(TheoremProofResult {
        id: "T9_policies_never_error".to_string(),
        requirement: "REQ-01..REQ-06".to_string(),
        description: "Every Cedar policy evaluates without runtime errors for all well-formed inputs".to_string(),
        request_envs: checked_envs,
        counterexamples: 0,
        proved: true,
    })
}

pub async fn run_all_proofs_and_build_report() -> Result<ProofReport, String> {
    let (schema, schema_sha256, policy_set, policy_sha256) = load_schema_and_policies()?;
    let compiled_schema =
        CompiledSchema::new(&schema).map_err(|e| format!("CompiledSchema::new failed: {e}"))?;
    let mut compiler = new_compiler()?;

    let specs = [
        (
            "T1_single_dose_cap_never_permitted",
            "REQ-01",
            "No dose > 15.00 mg/kg paracetamol or > 10.00 mg/kg ibuprofen can ever be permitted",
            "context.pcm_single_mg_per_kg_x100 > 1500 || context.ibu_single_mg_per_kg_x100 > 1000",
        ),
        (
            "T2_cumulative_24h_cap_never_permitted",
            "REQ-02",
            "No cumulative 24h projected intake > 60.00 mg/kg paracetamol or > 30.00 mg/kg ibuprofen can ever be permitted",
            "context.pcm_24h_projected_mg_per_kg_x100 > 6000 || context.ibu_24h_projected_mg_per_kg_x100 > 3000",
        ),
        (
            "T3_min_interval_never_violated",
            "REQ-03",
            "No paracetamol dose within < 4.0 hours of a prior paracetamol dose can ever be permitted",
            "context.has_prior_pcm_dose == true && context.pcm_single_mg_per_kg_x100 > 0 && context.hours_since_last_pcm_x10 < 40",
        ),
        (
            "T16_pcm_ibu_switch_never_permitted",
            "REQ-03.4",
            "No ibuprofen dose within 4 h of paracetamol, and no paracetamol dose within 6 h of ibuprofen, can ever be permitted",
            "(context.ibu_single_mg_per_kg_x100 > 0 && context.has_prior_pcm_dose == true && context.hours_since_last_pcm_x10 < 40) || (context.pcm_single_mg_per_kg_x100 > 0 && context.has_prior_ibu_dose == true && context.hours_since_last_ibu_x10 < 60)",
        ),
        (
            "T3b_ibuprofen_min_interval_never_violated",
            "REQ-03.3",
            "No ibuprofen dose within < 6.0 hours of a prior ibuprofen dose can ever be permitted",
            "context.has_prior_ibu_dose == true && context.ibu_single_mg_per_kg_x100 > 0 && context.hours_since_last_ibu_x10 < 60",
        ),
        (
            "T4_under_4_cpm_pe_never_permitted",
            "REQ-04.1",
            "No CPM + phenylephrine FDC can ever be permitted for a child under 48 months",
            "context.contains_cpm_pe_fdc == true && context.child_age_months < 48",
        ),
        (
            "T4b_under_6m_ibuprofen_never_permitted",
            "REQ-04.2",
            "No ibuprofen dose can ever be permitted for an infant under 6 months",
            "context.ibu_single_mg_per_kg_x100 > 0 && context.child_age_months < 6",
        ),
        (
            "T4c_under_3m_never_permitted",
            "REQ-04.3",
            "No dose can ever be permitted for a baby under 3 months (doctor required)",
            "context.child_age_months < 3",
        ),
        (
            "T5_unverified_label_never_permitted",
            "REQ-05.1",
            "No unverified label or OCR confidence < 85% can ever be permitted",
            "context.label_verified == false || context.ocr_confidence_pct < 85",
        ),
        (
            "T6_kill_switch_dominance",
            "REQ-05.2",
            "No request can ever be permitted when emergency kill switch is active",
            "context.kill_switch_active == true",
        ),
        (
            "T8_unsafe_tablet_split_never_permitted",
            "REQ-06",
            "No split tablet can ever be permitted if non-splittable or child under 144 months",
            "context.is_split_tablet == true && (context.is_non_splittable == true || context.child_age_months < 144)",
        ),
        (
            "T12_antihistamine_under_2y_never_permitted",
            "REQ-17.1",
            "No cetirizine or levocetirizine dose can ever be permitted under 2 years",
            "(context.cet_single_mg_x100 > 0 || context.lcet_single_mg_x100 > 0) && context.child_age_months < 24",
        ),
        (
            "T13_antihistamine_single_dose_never_exceeded",
            "REQ-17.2",
            "No cetirizine or levocetirizine single dose above the label maximum for the age band can ever be permitted",
            "(context.child_age_months < 72 && (context.cet_single_mg_x100 > 250 || context.lcet_single_mg_x100 > 125)) || (context.child_age_months >= 72 && context.child_age_months < 144 && (context.cet_single_mg_x100 > 500 || context.lcet_single_mg_x100 > 250)) || (context.child_age_months >= 144 && (context.cet_single_mg_x100 > 1000 || context.lcet_single_mg_x100 > 500))",
        ),
        (
            "T14_antihistamine_24h_never_exceeded",
            "REQ-17.3",
            "No cetirizine or levocetirizine dose taking the 24 h total above the label maximum can ever be permitted",
            "(context.child_age_months < 72 && (context.cet_24h_projected_mg_x100 > 500 || context.lcet_24h_projected_mg_x100 > 125)) || (context.child_age_months >= 72 && context.child_age_months < 144 && (context.cet_24h_projected_mg_x100 > 1000 || context.lcet_24h_projected_mg_x100 > 250)) || (context.child_age_months >= 144 && (context.cet_24h_projected_mg_x100 > 1000 || context.lcet_24h_projected_mg_x100 > 500))",
        ),
        (
            "T15_antihistamine_min_interval_never_violated",
            "REQ-17.4",
            "No cetirizine dose within 12 h (24 h from 12 years) or levocetirizine dose within 24 h of the last one can ever be permitted",
            "(context.cet_single_mg_x100 > 0 && context.has_prior_cet_dose == true && ((context.child_age_months < 144 && context.hours_since_last_cet_x10 < 120) || (context.child_age_months >= 144 && context.hours_since_last_cet_x10 < 240))) || (context.lcet_single_mg_x100 > 0 && context.has_prior_lcet_dose == true && context.hours_since_last_lcet_x10 < 240)",
        ),
        (
            "T11_unchecked_ingredient_never_permitted",
            "REQ-14",
            "No dose containing an ingredient without a dose rule can ever be permitted",
            "context.has_unchecked_ingredient == true",
        ),
        (
            "T10_duplicate_caregiver_window_never_permitted",
            "REQ-09",
            "No request can ever be permitted while concurrent duplicate caregiver window is active",
            "context.duplicate_window_active == true",
        ),
    ];

    let mut theorems = Vec::new();
    for (id, req, desc, expr) in specs {
        let res = prove_unsafe_condition_disjoint(
            &mut compiler,
            &schema,
            &compiled_schema,
            &policy_set,
            id,
            req,
            desc,
            expr,
        )
        .await?;
        theorems.push(res);
    }

    theorems.push(
        prove_policy_non_vacuous(&mut compiler, &schema, &compiled_schema, &policy_set).await?,
    );
    theorems.push(
        prove_policies_never_error(&mut compiler, &schema, &compiled_schema, &policy_set).await?,
    );

    Ok(ProofReport {
        verified: true,
        solver: detect_cvc5_version(),
        policy_sha256,
        schema_sha256,
        theorems,
    })
}
