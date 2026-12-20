import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import App, { resolveFamilyAndChild } from "./App";
import { localSimulator } from "./simulator";

describe("Doosri Nazar app", () => {
  beforeEach(() => {
    cleanup();
    window.history.replaceState(null, "", "/?family=fam-home");
    localSimulator.reset();
  });

  async function setUpChild() {
    await localSimulator.upsertChildProfile("fam-home", "child-1", { name: "Riya", ageMonths: 28, weightKg: 13 });
  }

  async function goTo(section: RegExp) {
    const nav = await screen.findByRole("navigation", { name: /Sections|हिस्से/ });
    fireEvent.click(within(nav).getByRole("button", { name: section }));
  }

  async function checkFromHome(productName: RegExp, amount: string) {
    await goTo(/Medicines/);
    const card = (await screen.findByText(productName, { selector: "h3" }, { timeout: 2000 })).closest("div.flex.flex-col") as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: /Check a dose/i }));
    await screen.findByRole("region", { name: "Safety Verdict" }).catch(() => screen.findByLabelText("Safety Verdict"));
    // The result has the screen to itself; "Check another dose" brings the form back with the same medicine.
    fireEvent.click(screen.getByRole("button", { name: /Check another dose/ }));
    fireEvent.change(screen.getByLabelText("How much will you give?"), { target: { value: amount } });
    fireEvent.click(screen.getByRole("button", { name: /Check this dose/i }));
  }

  async function uploadPhotoAndCheck() {
    const input = document.querySelector('section[aria-label="Check a dose"] input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["x"], "label.jpg", { type: "image/jpeg" })] } });
    await waitFor(() => expect(screen.getByRole("button", { name: /Check this dose/i })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: /Check this dose/i }));
  }

  it("asks for the child's details first, then shows the check and no technical details", async () => {
    render(<App />);
    expect(screen.getByText(/not medical advice/i)).toBeInTheDocument();
    await screen.findByText("First, tell us about your child");
    expect(screen.queryByText(/Check a dose before giving it/)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Child Name"), { target: { value: "Riya" } });
    fireEvent.change(screen.getByLabelText("Age in years"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("Age months"), { target: { value: "4" } });
    fireEvent.change(screen.getByLabelText("Weight in kg"), { target: { value: "13" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await screen.findByText(/Check a dose before giving it/);
    expect(screen.getByRole("heading", { name: "Riya" })).toBeInTheDocument();
    expect(screen.getByText(/2 yr 4 mo · 13 kg/)).toBeInTheDocument();
    await goTo(/Medicines/);
    expect(screen.getByText(/No medicines saved yet/)).toBeInTheDocument();
    for (const technical of [/AWS/, /Cedar/, /SymCC/, /Textract/, /LOCAL SIMULATOR/, /Simulate/, /Demo/]) {
      expect(screen.queryByText(technical)).not.toBeInTheDocument();
    }
  });

  it("shows shelf warnings as plain sentences, without codes", async () => {
    await setUpChild();
    await localSimulator.addCabinetItem("fam-home", { catalogProductId: "calpol_paediatric_drops_100", addedBy: "Mom" });
    await localSimulator.addCabinetItem("fam-home", { catalogProductId: "cpm_pe_pcm_cold_syrup", addedBy: "Mom" });
    render(<App />);
    await goTo(/Medicines/);
    const region = await screen.findByRole("region", { name: "Warnings about medicines at home" });
    expect(region.textContent?.length).toBeGreaterThan(20);
    expect(screen.queryByText("CONCENTRATION_MIXUP_RISK")).not.toBeInTheDocument();
  });

  it("a dose that is too much says don't give it and offers no way to log it", async () => {
    await setUpChild();
    await localSimulator.addCabinetItem("fam-home", { catalogProductId: "calpol_paediatric_drops_100", addedBy: "Mom" });
    render(<App />);
    await checkFromHome(/Calpol Paediatric Drops/i, "5");
    await screen.findByText("Don't give this dose");
    expect(screen.queryByText("SINGLE_DOSE_EXCEEDED")).not.toBeInTheDocument();
    // "How was this checked?" shows the math and where the limit comes from.
    fireEvent.click(screen.getByRole("button", { name: /How was this checked/ }));
    const math = screen.getByRole("region", { name: "How this dose was checked" });
    expect(math).toHaveTextContent("13 kg");
    expect(math).toHaveTextContent("500 mg — more than the limit"); // 5 ml of 100 mg/ml drops
    expect(math).toHaveTextContent("15 mg × 13 kg = 195 mg");
    expect(within(math).getAllByRole("link").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /I gave this dose/i })).not.toBeInTheDocument();
  });

  it("a safe dose can be logged and shows up for the partner", async () => {
    await setUpChild();
    await localSimulator.addCabinetItem("fam-home", { catalogProductId: "calpol_paediatric_syrup_120", addedBy: "Mom" });
    render(<App />);
    await checkFromHome(/Calpol Paediatric Suspension/i, "5");
    await screen.findByText("OK to give");
    fireEvent.click(screen.getByRole("button", { name: /I gave this dose/i }));
    await screen.findByText(/Logged — your partner can see it/);
    const ledger = await localSimulator.getChildLedger("fam-home", "child-1");
    expect(ledger.doses).toHaveLength(1);
  });

  it("takes the family from the link and generates one when missing", () => {
    window.history.replaceState(null, "", "/");
    const { familyId, childId } = resolveFamilyAndChild();
    expect(familyId).toMatch(/^fam-[a-z0-9]{6,}$/);
    expect(childId).toBe("child-1");
    expect(new URL(window.location.href).searchParams.get("family")).toBe(familyId);

    window.history.replaceState(null, "", "/?family=abc123");
    expect(resolveFamilyAndChild().familyId).toBe("abc123");
  });

  it("unreadable photo: picks Dolo 650 with a spelling slip, confirms it, and half a tablet is still too much for a toddler", async () => {
    await setUpChild();
    render(<App />);
    await screen.findByText(/Check a dose before giving it/);
    fireEvent.change(screen.getByLabelText("How much will you give?"), { target: { value: "0.5" } });
    fireEvent.click(screen.getByRole("button", { name: "tablets" }));
    await uploadPhotoAndCheck();

    await screen.findByText("Which medicine is this?");
    fireEvent.change(screen.getByLabelText("Search medicines"), { target: { value: "dollo 650" } });
    const result = await screen.findByText(/Dolo-650/i, { selector: "span" }, { timeout: 2000 });
    fireEvent.click(result);
    expect(screen.getByText(/Is this right\?/)).toBeInTheDocument();
    expect(screen.getByText(/Paracetamol 650 mg per tablet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Yes, check this dose/i }));

    await screen.findByText("Don't give this dose");
    expect(screen.queryByText("UNSAFE_TABLET_SPLIT")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /I gave this dose/i })).not.toBeInTheDocument();
  });

  it("not sure which medicine: asks for a photo of the back of the strip instead of guessing", async () => {
    await setUpChild();
    render(<App />);
    await screen.findByText(/Check a dose before giving it/);
    await uploadPhotoAndCheck();
    fireEvent.click(await screen.findByText(/I'm not sure which medicine this is/));
    expect(screen.getByText("No dose check without knowing the medicine")).toBeInTheDocument();
  });

  it("medicine without a dose rule shows Not checked, never a pass", async () => {
    const res = await localSimulator.evaluateDose({
      familyId: "fam-home",
      childId: "child-1",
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
      childId: "child-1",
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

  it("medicine picked from the list is marked so; stock drops after a logged dose", async () => {
    await setUpChild();
    render(<App />);
    await goTo(/Medicines/);
    await screen.findByText("Scan a medicine");

    fireEvent.click(screen.getByText("Choose from list"));
    fireEvent.change(screen.getByLabelText("Search medicines"), { target: { value: "calpol 120" } });
    fireEvent.click(await screen.findByText(/Calpol Paediatric Suspension \(120/i, { selector: "span" }, { timeout: 2000 }));
    await waitFor(() =>
      expect(screen.getAllByText(/Picked from list — check the strength on the bottle/).length).toBeGreaterThan(0)
    );

    // Check from the cabinet: syrup 5 mL is allowed, then logged, and the bottle's stock goes down.
    const cabinet = await localSimulator.getCabinet("fam-home");
    const syrup = cabinet.items.find((i) => i.productId === "calpol_paediatric_syrup_120");
    expect(syrup?.source).toBe("manual");
    await localSimulator.updateCabinetItem("fam-home", "calpol_paediatric_syrup_120", { quantityRemaining: 22 });
    const evalRes = await localSimulator.evaluateDose({
      familyId: "fam-home",
      childId: "child-1",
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
      childId: "child-1",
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
    await setUpChild();
    await sim.addCabinetItem("fam-home", { catalogProductId: "calpol_paediatric_syrup_120", addedBy: "Dad" });
    const ev = await sim.evaluateDose({
      familyId: "fam-home",
      childId: "child-1",
      caregiverId: "Mom",
      cabinetProductId: "calpol_paediatric_syrup_120",
      proposedAmount: 5,
      proposedUnit: "ml",
      language: "en",
    });
    if (!ev.ok || !ev.data.evalToken) throw new Error("expected ALLOW");
    await sim.commitDose({
      familyId: "fam-home",
      childId: "child-1",
      caregiverId: "Mom",
      evalToken: ev.data.evalToken,
      expectedVersion: ev.data.expectedVersion,
      idempotencyKey: "k2",
    });

    const tooEarly = await sim.createReminder("fam-home", "child-1", {
      dueAt: new Date(Date.now() + 3600 * 1000).toISOString(),
      proposedAmount: 5,
      proposedUnit: "ml",
      createdBy: "Mom",
      cabinetProductId: "calpol_paediatric_syrup_120",
    });
    expect(!tooEarly.ok && tooEarly.error.code).toBe("TOO_EARLY");

    const ok = await sim.createReminder("fam-home", "child-1", {
      dueAt: new Date(Date.now() + 4.5 * 3600 * 1000).toISOString(),
      proposedAmount: 5,
      proposedUnit: "ml",
      createdBy: "Mom",
      cabinetProductId: "calpol_paediatric_syrup_120",
    });
    if (!ok.ok) throw new Error("expected reminder");
    const notLogged = await sim.resolveReminder("fam-home", "child-1", ok.data.reminderId, {
      status: "given",
      caregiverId: "Dad",
      doseId: "dose_missing",
    });
    expect(!notLogged.ok && notLogged.error.code).toBe("DOSE_NOT_LOGGED");
    const skipped = await sim.resolveReminder("fam-home", "child-1", ok.data.reminderId, {
      status: "skipped",
      caregiverId: "Dad",
    });
    expect(skipped.ok).toBe(true);
    const again = await sim.resolveReminder("fam-home", "child-1", ok.data.reminderId, {
      status: "skipped",
      caregiverId: "Mom",
    });
    expect(!again.ok && again.error.code).toBe("ALREADY_RESOLVED");

    const ledger = await sim.getChildLedger("fam-home", "child-1");
    expect(ledger.nextEligibleAt.paracetamol).not.toBeNull();
  });

  it("half an ordinary tablet passes for an older child; slow-release tablets are never split", async () => {
    await localSimulator.upsertChildProfile("fam-teen", "child-1", { name: "Teen", ageMonths: 156, weightKg: 45 });
    const half = await localSimulator.evaluateDose({
      familyId: "fam-teen",
      childId: "child-1",
      caregiverId: "Mom",
      confirmedProductId: "dolo_650_tablet",
      proposedAmount: 0.5,
      proposedUnit: "tablet",
      language: "en",
    });
    expect(half.ok && half.data.verdict).toBe("ALLOW");
    const { mustNotSplit } = await import("./simulator");
    expect(mustNotSplit("Pantosec D SR")).toBe(true);
    expect(mustNotSplit("Dolo-650")).toBe(false);
  });

  it("after logging a dose, offers the next reminder under the verdict; Given then logs it", async () => {
    await setUpChild();
    await localSimulator.addCabinetItem("fam-home", { catalogProductId: "calpol_paediatric_syrup_120", addedBy: "Mom" });
    render(<App />);
    await checkFromHome(/Calpol Paediatric Suspension/i, "5");
    await screen.findByText("OK to give");
    fireEvent.click(screen.getByRole("button", { name: /I gave this dose/i }));
    await screen.findByText(/Set a reminder for Riya's next dose/);
    // The verdict stays on screen above the offer.
    expect(screen.getByText("OK to give")).toBeInTheDocument();

    const offer = screen.getByRole("form", { name: "Set a reminder" });
    await waitFor(() => expect(within(offer).getByRole("button", { name: /^Earliest/ })).toHaveClass("chip-on"));
    fireEvent.click(within(offer).getByRole("button", { name: "Set reminder" }));
    // Just the time: nothing else to read.
    expect(await screen.findByText(/^Reminder set for [^.]+\.$/)).toBeInTheDocument();
    await goTo(/Reminders/);
    const panel = screen.getByRole("region", { name: "Dose reminders" });
    await within(panel).findByText(/Calpol Paediatric Suspension.* · 5 ml/);

    // Giving it early is refused at "Given": the first dose was only just logged.
    fireEvent.click(within(panel).getByRole("button", { name: "Given" }));
    expect(await within(panel).findByRole("alert")).toHaveTextContent(/^Too early for this dose\. You can give it from [^.]+\.$/);
    expect((await localSimulator.getChildLedger("fam-home", "child-1")).doses).toHaveLength(1);
  });

  it("a too-soon dose offers a reminder for when it is OK, and 'Not given' offers the next one", async () => {
    await setUpChild();
    await localSimulator.addCabinetItem("fam-home", { catalogProductId: "calpol_paediatric_syrup_120", addedBy: "Mom" });
    const ev = await localSimulator.evaluateDose({
      familyId: "fam-home", childId: "child-1", caregiverId: "Mom",
      cabinetProductId: "calpol_paediatric_syrup_120", proposedAmount: 5, proposedUnit: "ml", language: "en",
    });
    if (!ev.ok || !ev.data.evalToken) throw new Error("expected ALLOW");
    await localSimulator.commitDose({
      familyId: "fam-home", childId: "child-1", caregiverId: "Mom",
      evalToken: ev.data.evalToken, expectedVersion: ev.data.expectedVersion, idempotencyKey: "k-soon",
    });
    render(<App />);
    await checkFromHome(/Calpol Paediatric Suspension/i, "5");
    await screen.findByText("Don't give this dose");
    await screen.findByText("Remind me when it's OK to give");
    // Too soon: the panel shows the last dose, the minimum gap and when it can be given.
    fireEvent.click(screen.getByRole("button", { name: /How was this checked/ }));
    const math = screen.getByRole("region", { name: "How this dose was checked" });
    expect(math).toHaveTextContent("Minimum gap between doses4 hours");
    expect(math).toHaveTextContent(/Can be given from/);
    expect(within(math).getByRole("link", { name: /American Academy of Pediatrics/ })).toBeInTheDocument();
    expect(math).not.toHaveTextContent(/Limit for one dose/);
    fireEvent.click(screen.getByRole("button", { name: "Set reminder" }));
    await screen.findByText(/^Reminder set for [^.]+\.$/);
    await goTo(/Reminders/);
    const panel = screen.getByRole("region", { name: "Dose reminders" });
    await within(panel).findByText(/Calpol Paediatric Suspension.* · 5 ml/);

    fireEvent.click(within(panel).getByRole("button", { name: "Not given" }));
    await within(panel).findByText(/marked as not given/);
    expect(within(panel).getByText("Set the next reminder?")).toBeInTheDocument();
  });

  it("a family can add a second child and switch between them", async () => {
    await setUpChild();
    render(<App />);
    await screen.findByRole("heading", { name: "Riya" });
    fireEvent.click(screen.getByRole("button", { name: "Add child" }));
    fireEvent.change(screen.getByLabelText("Child Name"), { target: { value: "Kabir" } });
    fireEvent.change(screen.getByLabelText("Age in years"), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("Age months"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Weight in kg"), { target: { value: "18" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByRole("heading", { name: "Kabir" });
    expect(screen.getByText(/5 years · 18 kg/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /Riya/ }));
    await screen.findByRole("heading", { name: "Riya" });
    expect(await localSimulator.listChildren("fam-home")).toHaveLength(2);
  });

  it("in Hindi, every screen and message is Hindi (only brand and child names stay as written)", async () => {
    localStorage.setItem("matragate.language", "hi");
    try {
      await setUpChild();
      await localSimulator.addCabinetItem("fam-home", { catalogProductId: "calpol_paediatric_syrup_120", addedBy: "Mom" });
      render(<App />);
      await goTo(/दवाइयाँ/);
      const card = (await screen.findByText(/Calpol Paediatric Suspension/i, { selector: "h3" })).closest("div.flex.flex-col") as HTMLElement;
      fireEvent.click(within(card).getByRole("button", { name: /खुराक जांचें/ }));
      await screen.findByText("देना ठीक है");
      fireEvent.click(screen.getByRole("button", { name: /मैंने यह खुराक दे दी/ }));
      const offer = await screen.findByRole("form", { name: "रिमाइंडर लगाएँ" });
      await waitFor(() => expect(within(offer).getByRole("button", { name: /^सबसे पहले/ })).toHaveClass("chip-on"));
      fireEvent.click(within(offer).getByRole("button", { name: "रिमाइंडर लगाएँ" }));
      await screen.findByText(/^रिमाइंडर .+ के लिए लग गया।$/);
      await goTo(/रिमाइंडर/);
      const panel = screen.getByRole("region", { name: "खुराक रिमाइंडर" });
      fireEvent.click(await within(panel).findByRole("button", { name: "दे दी" }));
      expect(await within(panel).findByRole("alert")).toHaveTextContent(/^अभी यह खुराक देना जल्दी है। इसे .+ से दे सकते हैं।$/);

      // Medicine names stay as printed on the bottle; "English" is the button that switches back.
      const text = (document.body.textContent ?? "")
        .split("Calpol Paediatric Suspension (120 mg/5 mL)").join(" ")
        .split("Riya").join(" ")
        .split("English").join(" ");
      expect(text.match(/[A-Za-z]{2,}/g) ?? []).toEqual([]);
    } finally {
      localStorage.removeItem("matragate.language");
    }
  });

  it("shows no limit percentages and no 'not before' lines", async () => {
    await setUpChild();
    await localSimulator.addCabinetItem("fam-home", { catalogProductId: "calpol_paediatric_syrup_120", addedBy: "Mom" });
    render(<App />);
    await checkFromHome(/Calpol Paediatric Suspension/i, "5");
    await screen.findByText("OK to give");
    fireEvent.click(screen.getByRole("button", { name: /I gave this dose/i }));
    await screen.findByText(/Logged — your partner can see it/);
    await screen.findByText(/Given in the last 24 hours/);
    expect(document.body.textContent).not.toMatch(/%|of the limit|not before/i);
  });
});

