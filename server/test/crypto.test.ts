import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { createVault } from "../src/crypto.js";

describe("vault", () => {
  const vault = createVault(randomBytes(32));

  it("round-trips", () => {
    const enc = vault.encrypt("hunter2 🔑");
    expect(enc).not.toContain("hunter2");
    expect(vault.decrypt(enc)).toBe("hunter2 🔑");
  });

  it("uses a fresh IV each time", () => {
    expect(vault.encrypt("x")).not.toBe(vault.encrypt("x"));
  });

  it("rejects tampering and the wrong key", () => {
    const enc = vault.encrypt("secret");
    const parts = enc.split(".");
    parts[3] = Buffer.from("garbage").toString("base64url");
    expect(() => vault.decrypt(parts.join("."))).toThrow();
    expect(() => createVault(randomBytes(32)).decrypt(enc)).toThrow();
  });
});
