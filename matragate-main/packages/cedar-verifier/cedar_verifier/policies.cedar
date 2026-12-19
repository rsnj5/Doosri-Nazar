// MATRAGATE Pediatric Safety Authorization Policies (Cedar v4)
// Invariant: Default-deny + Forbid Dominance ("AI Proposes, Formal Math Decides")

@id("permit_verified_safe_dose")
permit(
  principal is MatraGate::Caregiver,
  action in [MatraGate::Action::"ApproveDose", MatraGate::Action::"CommitDose"],
  resource is MatraGate::ChildProfile
) when {
  context.label_verified == true &&
  context.kill_switch_active == false
};

@id("forbid_kill_switch_active")
forbid(
  principal is MatraGate::Caregiver,
  action in [MatraGate::Action::"ApproveDose", MatraGate::Action::"CommitDose"],
  resource is MatraGate::ChildProfile
) when {
  context.kill_switch_active == true
};

// The label counts only when both readers agree on every salt and its mg, and the photo
// reader is at least 70% confident.
@id("forbid_unverified_or_clipped_label")
forbid(
  principal is MatraGate::Caregiver,
  action in [MatraGate::Action::"ApproveDose", MatraGate::Action::"CommitDose"],
  resource is MatraGate::ChildProfile
) when {
  context.label_verified == false ||
  context.ocr_confidence_pct < 70
};

@id("forbid_single_dose_exceeded")
forbid(
  principal is MatraGate::Caregiver,
  action in [MatraGate::Action::"ApproveDose", MatraGate::Action::"CommitDose"],
  resource is MatraGate::ChildProfile
) when {
  context.pcm_single_mg_per_kg_x100 > 1500 ||
  context.ibu_single_mg_per_kg_x100 > 1000
};

@id("forbid_cumulative_24h_exceeded")
forbid(
  principal is MatraGate::Caregiver,
  action in [MatraGate::Action::"ApproveDose", MatraGate::Action::"CommitDose"],
  resource is MatraGate::ChildProfile
) when {
  context.pcm_24h_projected_mg_per_kg_x100 > 6000 ||
  context.ibu_24h_projected_mg_per_kg_x100 > 3000
};

@id("forbid_min_interval_violated")
forbid(
  principal is MatraGate::Caregiver,
  action in [MatraGate::Action::"ApproveDose", MatraGate::Action::"CommitDose"],
  resource is MatraGate::ChildProfile
) when {
  (context.has_prior_pcm_dose == true &&
   context.pcm_single_mg_per_kg_x100 > 0 &&
   context.hours_since_last_pcm_x10 < 40) ||
  (context.has_prior_ibu_dose == true &&
   context.ibu_single_mg_per_kg_x100 > 0 &&
   context.hours_since_last_ibu_x10 < 60)
};

// REQ-03.4: the NHS advises not giving paracetamol and ibuprofen at the same time, and switching
// between them only if a doctor or nurse says so. So ibuprofen is refused within paracetamol's
// 4 h gap, and paracetamol within ibuprofen's 6 h gap.
@id("forbid_pcm_ibu_switch_without_advice")
forbid(
  principal is MatraGate::Caregiver,
  action in [MatraGate::Action::"ApproveDose", MatraGate::Action::"CommitDose"],
  resource is MatraGate::ChildProfile
) when {
  (context.ibu_single_mg_per_kg_x100 > 0 &&
   context.has_prior_pcm_dose == true &&
   context.hours_since_last_pcm_x10 < 40) ||
  (context.pcm_single_mg_per_kg_x100 > 0 &&
   context.has_prior_ibu_dose == true &&
   context.hours_since_last_ibu_x10 < 60)
};

@id("forbid_under_4_cpm_pe_fdc")
forbid(
  principal is MatraGate::Caregiver,
  action in [MatraGate::Action::"ApproveDose", MatraGate::Action::"CommitDose"],
  resource is MatraGate::ChildProfile
) when {
  context.contains_cpm_pe_fdc == true &&
  context.child_age_months < 48
};

@id("forbid_under_6m_ibuprofen")
forbid(
  principal is MatraGate::Caregiver,
  action in [MatraGate::Action::"ApproveDose", MatraGate::Action::"CommitDose"],
  resource is MatraGate::ChildProfile
) when {
  context.ibu_single_mg_per_kg_x100 > 0 &&
  context.child_age_months < 6
};

// REQ-04.3: under 3 months every dose needs a doctor. Paracetamol labels say "do not give
// under 2 months" and allow 2-3 months only in narrow cases the app cannot verify; NICE NG143
// treats fever >= 38 C under 3 months as high risk for serious illness.
@id("forbid_under_3m_doctor_required")
forbid(
  principal is MatraGate::Caregiver,
  action in [MatraGate::Action::"ApproveDose", MatraGate::Action::"CommitDose"],
  resource is MatraGate::ChildProfile
) when {
  context.child_age_months < 3
};

// Ordinary tablets may be halved (the dose limits still apply to the half). Capsules and
// slow-release or enteric-coated tablets (SR, ER, CR, XR, MR, DSR, EC) must never be split.
@id("forbid_unsafe_tablet_split")
forbid(
  principal is MatraGate::Caregiver,
  action in [MatraGate::Action::"ApproveDose", MatraGate::Action::"CommitDose"],
  resource is MatraGate::ChildProfile
) when {
  context.is_split_tablet == true &&
  context.is_non_splittable == true
};

@id("forbid_duplicate_caregiver_window")
forbid(
  principal is MatraGate::Caregiver,
  action in [MatraGate::Action::"ApproveDose", MatraGate::Action::"CommitDose"],
  resource is MatraGate::ChildProfile
) when {
  context.duplicate_window_active == true
};

@id("forbid_unchecked_ingredient")
forbid(
  principal is MatraGate::Caregiver,
  action in [MatraGate::Action::"ApproveDose", MatraGate::Action::"CommitDose"],
  resource is MatraGate::ChildProfile
) when {
  context.has_unchecked_ingredient == true
};

// REQ-17: cetirizine and levocetirizine, age-banded limits from product labels (stricter of the
// US and UK/EU labels where they differ; see packages/pk-engine/pk_engine/antihistamines.py).
// Both labels say not under 2 years without a doctor.
@id("forbid_antihistamine_under_2y")
forbid(
  principal is MatraGate::Caregiver,
  action in [MatraGate::Action::"ApproveDose", MatraGate::Action::"CommitDose"],
  resource is MatraGate::ChildProfile
) when {
  (context.cet_single_mg_x100 > 0 || context.lcet_single_mg_x100 > 0) &&
  context.child_age_months < 24
};

@id("forbid_antihistamine_single_dose_exceeded")
forbid(
  principal is MatraGate::Caregiver,
  action in [MatraGate::Action::"ApproveDose", MatraGate::Action::"CommitDose"],
  resource is MatraGate::ChildProfile
) when {
  (context.child_age_months < 72 &&
   (context.cet_single_mg_x100 > 250 || context.lcet_single_mg_x100 > 125)) ||
  (context.child_age_months >= 72 && context.child_age_months < 144 &&
   (context.cet_single_mg_x100 > 500 || context.lcet_single_mg_x100 > 250)) ||
  (context.child_age_months >= 144 &&
   (context.cet_single_mg_x100 > 1000 || context.lcet_single_mg_x100 > 500))
};

@id("forbid_antihistamine_24h_exceeded")
forbid(
  principal is MatraGate::Caregiver,
  action in [MatraGate::Action::"ApproveDose", MatraGate::Action::"CommitDose"],
  resource is MatraGate::ChildProfile
) when {
  (context.child_age_months < 72 &&
   (context.cet_24h_projected_mg_x100 > 500 || context.lcet_24h_projected_mg_x100 > 125)) ||
  (context.child_age_months >= 72 && context.child_age_months < 144 &&
   (context.cet_24h_projected_mg_x100 > 1000 || context.lcet_24h_projected_mg_x100 > 250)) ||
  (context.child_age_months >= 144 &&
   (context.cet_24h_projected_mg_x100 > 1000 || context.lcet_24h_projected_mg_x100 > 500))
};

@id("forbid_antihistamine_min_interval")
forbid(
  principal is MatraGate::Caregiver,
  action in [MatraGate::Action::"ApproveDose", MatraGate::Action::"CommitDose"],
  resource is MatraGate::ChildProfile
) when {
  (context.cet_single_mg_x100 > 0 && context.has_prior_cet_dose == true &&
   ((context.child_age_months < 144 && context.hours_since_last_cet_x10 < 120) ||
    (context.child_age_months >= 144 && context.hours_since_last_cet_x10 < 240))) ||
  (context.lcet_single_mg_x100 > 0 && context.has_prior_lcet_dose == true &&
   context.hours_since_last_lcet_x10 < 240)
};
