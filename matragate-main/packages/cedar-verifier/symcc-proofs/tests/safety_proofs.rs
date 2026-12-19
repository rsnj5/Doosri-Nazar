use cedar_policy_symcc::CompiledSchema;
use matragate_symcc_proofs::{
    load_schema_and_policies, new_compiler, prove_policies_never_error, prove_policy_non_vacuous,
    prove_unsafe_condition_disjoint, repo_paths, run_all_proofs_and_build_report,
};

async fn run_disjoint_proof(id: &str, req: &str, desc: &str, expr: &str) {
    let (schema, _, policy_set, _) =
        load_schema_and_policies().expect("failed loading schema and policies");
    let compiled_schema =
        CompiledSchema::new(&schema).expect("failed compiling cedar schema for symcc");
    let mut compiler = new_compiler().expect("failed initializing cvc5 compiler");

    let result = prove_unsafe_condition_disjoint(
        &mut compiler,
        &schema,
        &compiled_schema,
        &policy_set,
        id,
        req,
        desc,
        expr,
    )
    .await
    .unwrap_or_else(|e| panic!("{e}"));

    assert!(result.proved);
    assert_eq!(result.counterexamples, 0);
    assert_eq!(
        result.request_envs.len(),
        2,
        "Expected proofs across both ApproveDose and CommitDose RequestEnvs"
    );
}

#[tokio::test]
async fn t1_single_dose_cap_never_permitted() {
    run_disjoint_proof(
        "T1_single_dose_cap_never_permitted",
        "REQ-01",
        "No single dose > 15.00 mg/kg PCM or > 10.00 mg/kg IBU permitted",
        "context.pcm_single_mg_per_kg_x100 > 1500 || context.ibu_single_mg_per_kg_x100 > 1000",
    )
    .await;
}

#[tokio::test]
async fn t2_cumulative_24h_cap_never_permitted() {
    run_disjoint_proof(
        "T2_cumulative_24h_cap_never_permitted",
        "REQ-02",
        "No 24h projected intake > 60.00 mg/kg PCM or > 30.00 mg/kg IBU permitted",
        "context.pcm_24h_projected_mg_per_kg_x100 > 6000 || context.ibu_24h_projected_mg_per_kg_x100 > 3000",
    )
    .await;
}

#[tokio::test]
async fn t3_min_interval_never_violated() {
    run_disjoint_proof(
        "T3_min_interval_never_violated",
        "REQ-03",
        "No paracetamol dose < 4.0h after prior paracetamol dose permitted",
        "context.has_prior_pcm_dose == true && context.pcm_single_mg_per_kg_x100 > 0 && context.hours_since_last_pcm_x10 < 40",
    )
    .await;
}

#[tokio::test]
async fn t4_under_4_cpm_pe_never_permitted() {
    run_disjoint_proof(
        "T4_under_4_cpm_pe_never_permitted",
        "REQ-04.1",
        "No CPM+PE FDC permitted under 48 months",
        "context.contains_cpm_pe_fdc == true && context.child_age_months < 48",
    )
    .await;
}

#[tokio::test]
async fn t4b_under_6m_ibuprofen_never_permitted() {
    run_disjoint_proof(
        "T4b_under_6m_ibuprofen_never_permitted",
        "REQ-04.2",
        "No ibuprofen dose permitted under 6 months",
        "context.ibu_single_mg_per_kg_x100 > 0 && context.child_age_months < 6",
    )
    .await;
}

#[tokio::test]
async fn t5_unverified_label_never_permitted() {
    run_disjoint_proof(
        "T5_unverified_label_never_permitted",
        "REQ-05.1",
        "No unverified label or OCR confidence < 85% permitted",
        "context.label_verified == false || context.ocr_confidence_pct < 85",
    )
    .await;
}

#[tokio::test]
async fn t6_kill_switch_dominance() {
    run_disjoint_proof(
        "T6_kill_switch_dominance",
        "REQ-05.2",
        "No dose permitted when kill switch is active",
        "context.kill_switch_active == true",
    )
    .await;
}

#[tokio::test]
async fn t7_policy_non_vacuous() {
    let (schema, _, policy_set, _) =
        load_schema_and_policies().expect("failed loading schema and policies");
    let compiled_schema =
        CompiledSchema::new(&schema).expect("failed compiling cedar schema for symcc");
    let mut compiler = new_compiler().expect("failed initializing cvc5 compiler");

    let result = prove_policy_non_vacuous(&mut compiler, &schema, &compiled_schema, &policy_set)
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    assert!(result.proved);
    assert_eq!(result.request_envs.len(), 2);
}

#[tokio::test]
async fn t8_unsafe_tablet_split_never_permitted() {
    run_disjoint_proof(
        "T8_unsafe_tablet_split_never_permitted",
        "REQ-06",
        "No split tablet permitted if non-splittable or child < 144 months",
        "context.is_split_tablet == true && (context.is_non_splittable == true || context.child_age_months < 144)",
    )
    .await;
}

#[tokio::test]
async fn t9_policies_never_error() {
    let (schema, _, policy_set, _) =
        load_schema_and_policies().expect("failed loading schema and policies");
    let compiled_schema =
        CompiledSchema::new(&schema).expect("failed compiling cedar schema for symcc");
    let mut compiler = new_compiler().expect("failed initializing cvc5 compiler");

    let result = prove_policies_never_error(&mut compiler, &schema, &compiled_schema, &policy_set)
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    assert!(result.proved);
    assert_eq!(result.request_envs.len(), 2);
}

#[tokio::test]
async fn t10_duplicate_caregiver_window_never_permitted() {
    run_disjoint_proof(
        "T10_duplicate_caregiver_window_never_permitted",
        "REQ-09",
        "No dose permitted while duplicate caregiver window is active",
        "context.duplicate_window_active == true",
    )
    .await;
}

#[tokio::test]
async fn t3b_ibuprofen_min_interval_never_violated() {
    run_disjoint_proof(
        "T3b_ibuprofen_min_interval_never_violated",
        "REQ-03.3",
        "No ibuprofen dose < 6.0h after prior ibuprofen dose permitted",
        "context.has_prior_ibu_dose == true && context.ibu_single_mg_per_kg_x100 > 0 && context.hours_since_last_ibu_x10 < 60",
    )
    .await;
}

#[tokio::test]
async fn t11_unchecked_ingredient_never_permitted() {
    run_disjoint_proof(
        "T11_unchecked_ingredient_never_permitted",
        "REQ-14",
        "No dose with an ingredient lacking a dose rule permitted",
        "context.has_unchecked_ingredient == true",
    )
    .await;
}

#[tokio::test]
async fn t4c_under_3m_never_permitted() {
    run_disjoint_proof(
        "T4c_under_3m_never_permitted",
        "REQ-04.3",
        "No dose permitted for a baby under 3 months",
        "context.child_age_months < 3",
    )
    .await;
}

#[tokio::test]
async fn t12_antihistamine_under_2y_never_permitted() {
    run_disjoint_proof(
        "T12_antihistamine_under_2y_never_permitted",
        "REQ-17.1",
        "No cetirizine or levocetirizine dose can ever be permitted under 2 years",
        "(context.cet_single_mg_x100 > 0 || context.lcet_single_mg_x100 > 0) && context.child_age_months < 24",
    )
    .await;
}

#[tokio::test]
async fn t13_antihistamine_single_dose_never_exceeded() {
    run_disjoint_proof(
        "T13_antihistamine_single_dose_never_exceeded",
        "REQ-17.2",
        "No cetirizine or levocetirizine single dose above the label maximum for the age band can ever be permitted",
        "(context.child_age_months < 72 && (context.cet_single_mg_x100 > 250 || context.lcet_single_mg_x100 > 125)) || (context.child_age_months >= 72 && context.child_age_months < 144 && (context.cet_single_mg_x100 > 500 || context.lcet_single_mg_x100 > 250)) || (context.child_age_months >= 144 && (context.cet_single_mg_x100 > 1000 || context.lcet_single_mg_x100 > 500))",
    )
    .await;
}

#[tokio::test]
async fn t14_antihistamine_24h_never_exceeded() {
    run_disjoint_proof(
        "T14_antihistamine_24h_never_exceeded",
        "REQ-17.3",
        "No cetirizine or levocetirizine dose taking the 24 h total above the label maximum can ever be permitted",
        "(context.child_age_months < 72 && (context.cet_24h_projected_mg_x100 > 500 || context.lcet_24h_projected_mg_x100 > 125)) || (context.child_age_months >= 72 && context.child_age_months < 144 && (context.cet_24h_projected_mg_x100 > 1000 || context.lcet_24h_projected_mg_x100 > 250)) || (context.child_age_months >= 144 && (context.cet_24h_projected_mg_x100 > 1000 || context.lcet_24h_projected_mg_x100 > 500))",
    )
    .await;
}

#[tokio::test]
async fn t15_antihistamine_min_interval_never_violated() {
    run_disjoint_proof(
        "T15_antihistamine_min_interval_never_violated",
        "REQ-17.4",
        "No cetirizine dose within 12 h (24 h from 12 years) or levocetirizine dose within 24 h of the last one can ever be permitted",
        "(context.cet_single_mg_x100 > 0 && context.has_prior_cet_dose == true && ((context.child_age_months < 144 && context.hours_since_last_cet_x10 < 120) || (context.child_age_months >= 144 && context.hours_since_last_cet_x10 < 240))) || (context.lcet_single_mg_x100 > 0 && context.has_prior_lcet_dose == true && context.hours_since_last_lcet_x10 < 240)",
    )
    .await;
}

#[tokio::test]
async fn t16_pcm_ibu_switch_never_permitted() {
    run_disjoint_proof(
        "T16_pcm_ibu_switch_never_permitted",
        "REQ-03.4",
        "No ibuprofen dose within 4 h of paracetamol, and no paracetamol dose within 6 h of ibuprofen, can ever be permitted",
        "(context.ibu_single_mg_per_kg_x100 > 0 && context.has_prior_pcm_dose == true && context.hours_since_last_pcm_x10 < 40) || (context.pcm_single_mg_per_kg_x100 > 0 && context.has_prior_ibu_dose == true && context.hours_since_last_ibu_x10 < 60)",
    )
    .await;
}

#[tokio::test]
async fn z_emit_verified_proof_report() {
    let report = run_all_proofs_and_build_report()
        .await
        .unwrap_or_else(|e| panic!("Formal SMT verification failed: {e}"));
    assert!(report.verified);
    assert!(report.theorems.len() >= 19);
    assert!(report.theorems.iter().all(|t| t.proved && t.counterexamples == 0));

    let (_, _, report_path) = repo_paths();
    let json = serde_json::to_string_pretty(&report).expect("serialize proof report");
    std::fs::write(&report_path, format!("{json}\n"))
        .unwrap_or_else(|e| panic!("failed writing {}: {e}", report_path.display()));
}
