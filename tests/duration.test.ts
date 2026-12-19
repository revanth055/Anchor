import { describe, expect, it } from "vitest";
import { parseDuration } from "../src/duration.js";

describe("parseDuration", () => {
  it("parses numbers and all supported duration units", () => {
    expect(parseDuration(250)).toBe(250);
    expect(parseDuration("50ms")).toBe(50);
    expect(parseDuration("5s")).toBe(5000);
    expect(parseDuration("10m")).toBe(600_000);
    expect(parseDuration("48h")).toBe(48 * 60 * 60 * 1000);
    expect(parseDuration("7d")).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it("rejects invalid durations", () => {
    expect(() => parseDuration(-5)).toThrow();
    expect(() => parseDuration("5w" as never)).toThrow();
    expect(() => parseDuration("abc" as never)).toThrow();
  });
});
