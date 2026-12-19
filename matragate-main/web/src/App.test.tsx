import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import App, { resolveFamilyAndChild } from "./App";
import { localSimulator } from "./simulator";

describe("MATRAGATE 2 AM PWA", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/?family=fam-home");
    localSimulator.reset();
  });

  it("renders persistent safety disclaimer, Home Medicine Cabinet shelf hazards, and AWS Live Proof HUD", async () => {
    render(<App />);

    expect(
      screen.getByText(/Safety double-check tool only — NOT medical advice/i)
    ).toBeInTheDocument();

    // Pre-seeded cabinet has Calpol Drops + Sinarest New Syrup => triggers shelf hazards
    await waitFor(() => {
      expect(screen.getByText("CONCENTRATION_MIXUP_RISK")).toBeInTheDocument();
      expect(screen.getByText("HIDDEN_PARACETAMOL_STACKING_RISK")).toBeInTheDocument();
      expect(screen.getByText("UNDER_4_RESTRICTED_ITEM_ON_SHELF")).toBeInTheDocument();
    });

    // AWS Live Proof HUD displays region, SymCC 18/18, and simulator mode badge
    expect(screen.getByText("AWS Live Proof HUD")).toBeInTheDocument();
    expect(screen.getAllByText(/SymCC Formal Proofs: 18\/18 Verified/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText("LOCAL SIMULATOR").length).toBeGreaterThan(0);
    expect(screen.getByText("ap-south-1")).toBeInTheDocument();
  });

  it("strictly disables Confirm & Log Dose on DENY (drops mix-up & scissor-cut strip)", async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("Drops Mix-Up 5mL")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("Drops Mix-Up 5mL"));

    await waitFor(() => {
      expect(screen.getByText(/DENY — SAFETY BLOCK/i)).toBeInTheDocument();
      expect(screen.getByText("SINGLE_DOSE_EXCEEDED")).toBeInTheDocument();
    });

    const commitBtn = screen.getByRole("button", { name: /Confirm & Log Dose/i });
    expect(commitBtn).toBeDisabled();

    // Test scissor-cut Dolo strip fail-closed amber banner
    fireEvent.click(screen.getByText("Scissor-Cut Dolo Strip"));

    await waitFor(() => {
      expect(screen.getByText(/REFUSED — UNVERIFIABLE LABEL/i)).toBeInTheDocument();
      expect(screen.getByText("UNVERIFIABLE_LABEL")).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /Confirm & Log Dose/i })).toBeDisabled();
  });

  it("enables Confirm & Log Dose on ALLOW and simulates 2-phone concurrent race (201 vs 409)", async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("Safe Syrup 5mL")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("Safe Syrup 5mL"));

    await waitFor(() => {
      expect(screen.getByText(/ALLOW — WITHIN SAFE BOUNDS/i)).toBeInTheDocument();
    });

    const commitBtn = screen.getByRole("button", { name: /Confirm & Log Dose/i });
    expect(commitBtn).toBeEnabled();

    const raceBtn = screen.getByRole("button", {
      name: /Simulate Concurrent Parent Race \(2 Phones\)/i,
    });
    expect(raceBtn).toBeEnabled();

    fireEvent.click(raceBtn);

    await waitFor(() => {
      expect(screen.getByText("Phone A: 201 COMMITTED")).toBeInTheDocument();
      expect(
        screen.getByText("Phone B: 409 DUPLICATE_CAREGIVER_RACE BLOCKED")
      ).toBeInTheDocument();
    });
  });

  it("takes the family from the link and generates one when missing", () => {
    window.history.replaceState(null, "", "/");
    const { familyId, childId } = resolveFamilyAndChild();
    expect(familyId).toMatch(/^fam-[a-z0-9]{6,}$/);
    expect(childId).toBe("aarav");
    expect(new URL(window.location.href).searchParams.get("family")).toBe(familyId);

    window.history.replaceState(null, "", "/?family=abc123");
    expect(resolveFamilyAndChild().familyId).toBe("abc123");
  });

  it("cut strip: picks Dolo 650 with spelling slip, confirms composition, and still blocks the split", async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByText("Scissor-Cut Dolo Strip")).toBeInTheDocument());
    fireEvent.click(screen.getByText("Scissor-Cut Dolo Strip"));

    await waitFor(() => expect(screen.getByText("Which medicine is this?")).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText("Search medicines"), { target: { value: "dollo 650" } });

    const result = await screen.findByText(/Dolo-650/i, { selector: "span" }, { timeout: 2000 });
    fireEvent.click(result);
    expect(screen.getByText(/Is this right\?/)).toBeInTheDocument();
    expect(screen.getByText(/Paracetamol 650 mg per tablet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Yes, check this dose/i }));

    await waitFor(() => {
      expect(screen.getByTestId("identification-badge")).toHaveTextContent("Confirmed by you");
      expect(screen.getByText("UNSAFE_TABLET_SPLIT")).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /Confirm & Log Dose/i })).toBeDisabled();
  });

  it("not sure which medicine: asks for a photo of the back of the strip instead of guessing", async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByText("Scissor-Cut Dolo Strip")).toBeInTheDocument());
    fireEvent.click(screen.getByText("Scissor-Cut Dolo Strip"));
    fireEvent.click(await screen.findByText(/I'm not sure which medicine this is/));
    expect(screen.getByText("No dose check without knowing the medicine")).toBeInTheDocument();
  });

  it("medicine without a dose rule shows Not checked, never a pass", async () => {
    const res = await localSimulator.evaluateDose({
      familyId: "fam-home",
      childId: "aarav",
      caregiverId: "Mom",
      confirmedProductId: "meftal_p_suspension",
      proposedAmount: 2.5,
      proposedUnit: "ml",
      language: "en",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.verdict).toBe("DENY");
    expect(res.data.reasonCodes).toContain("NO_DOSE_RULE");
    expect(res.data.pkSummary.uncheckedIngredients).toContain("mefenamic_acid");
  });

  it("cetirizine is checked against the label limit for the child's age (REQ-17)", async () => {
    const base = {
      familyId: "fam-cet",
      childId: "aarav",
      caregiverId: "Mom" as const,
      confirmedProductId: "cetirizine_syrup_5",
      proposedUnit: "ml" as const,
      language: "en" as const,
    };
    const tooMuch = await localSimulator.evaluateDose({ ...base, proposedAmount: 5 });
    expect(tooMuch.ok).toBe(true);
    if (!tooMuch.ok) return;
    expect(tooMuch.data.verdict).toBe("DENY");
    expect(tooMuch.data.reasonCodes).toContain("ANTIHISTAMINE_SINGLE_DOSE_EXCEEDED");
    expect(tooMuch.data.explanationText).toContain("2.5 mg per dose");

    const ok = await localSimulator.evaluateDose({ ...base, proposedAmount: 2.5 });
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.data.verdict).toBe("ALLOW");
    expect(ok.data.pkSummary.antihistamines?.cetirizine.max24hMg).toBe(5);
  });

  it("manual cabinet add is labelled unverified; verified scan adds as label; stock drops after a logged dose", async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByText("Scan my cabinet")).toBeInTheDocument());

    fireEvent.click(screen.getByText("Pick from list (manual)"));
    fireEvent.change(screen.getByLabelText("Search medicines to add"), { target: { value: "calpol 120" } });
    fireEvent.click(await screen.findByText(/Calpol Paediatric Suspension \(120/i, { selector: "span" }, { timeout: 2000 }));
    await waitFor(() =>
      expect(screen.getAllByText("Added manually, not verified from label").length).toBeGreaterThan(0)
    );

    fireEvent.click(screen.getByText("Scan my cabinet"));
    fireEvent.click(screen.getByText("Demo: Cut Dolo strip"));
    await waitFor(() => expect(screen.getByText(/Not added: the label could not be verified/)).toBeInTheDocument());

    // Check from the cabinet: syrup 5 mL is allowed, then logged, and the bottle's stock goes down.
    const cabinet = await localSimulator.getCabinet("fam-home");
    const syrup = cabinet.items.find((i) => i.productId === "calpol_paediatric_syrup_120");
    expect(syrup?.source).toBe("manual");
    await localSimulator.updateCabinetItem("fam-home", "calpol_paediatric_syrup_120", { quantityRemaining: 22 });
    const evalRes = await localSimulator.evaluateDose({
      familyId: "fam-home",
      childId: "aarav",
      caregiverId: "Mom",
      cabinetProductId: "calpol_paediatric_syrup_120",
      proposedAmount: 5,
      proposedUnit: "ml",
      language: "en",
    });
    expect(evalRes.ok && evalRes.data.verdict).toBe("ALLOW");
    if (!evalRes.ok || !evalRes.data.evalToken) return;
    await localSimulator.commitDose({
      familyId: "fam-home",
      childId: "aarav",
      caregiverId: "Mom",
      evalToken: evalRes.data.evalToken,
      expectedVersion: evalRes.data.expectedVersion,
      idempotencyKey: "k1",
    });
    const after = await localSimulator.getCabinet("fam-home");
    expect(after.items.find((i) => i.productId === "calpol_paediatric_syrup_120")?.quantityRemaining).toBe(17);
    expect(after.hazards.map((h) => h.code)).toContain("LOW_STOCK");
  });

  it("reminders: refuse a time before the minimum gap; Given needs a logged dose; other parent sees 409", async () => {
    const sim = localSimulator;
    await sim.addCabinetItem("fam-home", { catalogProductId: "calpol_paediatric_syrup_120", addedBy: "Dad" });
    const ev = await sim.evaluateDose({
      familyId: "fam-home",
      childId: "aarav",
      caregiverId: "Mom",
      cabinetProductId: "calpol_paediatric_syrup_120",
      proposedAmount: 5,
      proposedUnit: "ml",
      language: "en",
    });
    if (!ev.ok || !ev.data.evalToken) throw new Error("expected ALLOW");
    await sim.commitDose({
      familyId: "fam-home",
      childId: "aarav",
      caregiverId: "Mom",
      evalToken: ev.data.evalToken,
      expectedVersion: ev.data.expectedVersion,
      idempotencyKey: "k2",
    });

    const tooEarly = await sim.createReminder("fam-home", "aarav", {
      dueAt: new Date(Date.now() + 3600 * 1000).toISOString(),
      proposedAmount: 5,
      proposedUnit: "ml",
      createdBy: "Mom",
      cabinetProductId: "calpol_paediatric_syrup_120",
    });
    expect(!tooEarly.ok && tooEarly.error.code).toBe("TOO_EARLY");

    const ok = await sim.createReminder("fam-home", "aarav", {
      dueAt: new Date(Date.now() + 4.5 * 3600 * 1000).toISOString(),
      proposedAmount: 5,
      proposedUnit: "ml",
      createdBy: "Mom",
      cabinetProductId: "calpol_paediatric_syrup_120",
    });
    if (!ok.ok) throw new Error("expected reminder");
    const notLogged = await sim.resolveReminder("fam-home", "aarav", ok.data.reminderId, {
      status: "given",
      caregiverId: "Dad",
      doseId: "dose_missing",
    });
    expect(!notLogged.ok && notLogged.error.code).toBe("DOSE_NOT_LOGGED");
    const skipped = await sim.resolveReminder("fam-home", "aarav", ok.data.reminderId, {
      status: "skipped",
      caregiverId: "Dad",
    });
    expect(skipped.ok).toBe(true);
    const again = await sim.resolveReminder("fam-home", "aarav", ok.data.reminderId, {
      status: "skipped",
      caregiverId: "Mom",
    });
    expect(!again.ok && again.error.code).toBe("ALREADY_RESOLVED");

    const ledger = await sim.getChildLedger("fam-home", "aarav");
    expect(ledger.nextEligibleAt.paracetamol).not.toBeNull();
  });
});
