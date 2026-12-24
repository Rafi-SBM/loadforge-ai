import { describe, expect, it } from "vitest";
import { controlApiUrl } from "./api";

describe("controlApiUrl", () => {
  it("supports same-origin Worker routes", () => {
    expect(controlApiUrl("api/system", "")).toBe("/api/system");
  });

  it("normalizes hosted control-plane URLs", () => {
    expect(controlApiUrl("/api/runs/run_1", "https://control.example/")).toBe(
      "https://control.example/api/runs/run_1",
    );
  });
});
