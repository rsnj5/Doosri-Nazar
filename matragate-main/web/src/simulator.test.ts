import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalMatraGateSimulator } from "./simulator";

const base = { familyId: "fam-home", childId: "aarav", caregiverId: "Mom", proposedUnit: "ml" as const, language: "en" as const };

async function evaluate(sim: LocalMatraGateSimulator, productId: string, mL: number) {
  const res = await sim.evaluateDose({ ...base, confirmedProductId: productId, proposedAmount: mL });
  if (!res.ok) throw new Error(JSON.stringify(res.error));
  return res.data;
}

describe("paracetamol gap and paracetamol/ibuprofen switch (REQ-03.1, REQ-03.4)", () => {
  afterEach(() => vi.useRealTimers());

  it("lets cetirizine through 2 h after paracetamol, but not ibuprofen", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T08:00:00Z"));
    const sim = new LocalMatraGateSimulator();
    const pcm = await evaluate(sim, "calpol_paediatric_syrup_120", 5);
    expect(pcm.reasonCodes).toEqual(["SAFE_WITHIN_LIMITS"]);
    expect(pcm.verdict).toBe("ALLOW");
    const commit = await sim.commitDose({
      ...base,
      evalToken: pcm.evalToken as string,
      expectedVersion: pcm.expectedVersion,
      idempotencyKey: "sim-test-0001",
    });
    expect(commit.ok).toBe(true);

    vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));

    const cet = await evaluate(sim, "cetirizine_syrup_5", 2.5);
    expect(cet.reasonCodes).toEqual(["SAFE_WITHIN_LIMITS"]);
    expect(cet.verdict).toBe("ALLOW");

    const ibu = await evaluate(sim, "ibugesic_plus_syrup", 5);
    expect(ibu.verdict).toBe("DENY");
    expect(ibu.reasonCodes).toContain("PCM_IBU_SWITCH_NEEDS_ADVICE");

    const ledger = await sim.getChildLedger("fam-home", "aarav");
    expect(ledger.nextEligibleAt?.paracetamol).toBe("2026-12-01T12:00:00.000Z");
    expect(ledger.nextEligibleAt?.ibuprofen).toBe("2026-12-01T12:00:00.000Z");
  });
});
