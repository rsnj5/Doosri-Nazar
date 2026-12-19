import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import App from "./App";
import { localSimulator } from "./simulator";

describe("MATRAGATE 2 AM PWA", () => {
  beforeEach(() => {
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

    // AWS Live Proof HUD displays region, SymCC 11/11, and simulator mode badge
    expect(screen.getByText("AWS Live Proof HUD")).toBeInTheDocument();
    expect(screen.getAllByText(/SymCC Formal Proofs: 11\/11 Verified/i).length).toBeGreaterThan(0);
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
});
