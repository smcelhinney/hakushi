import { describe, expect, it } from "vitest";
import { describeImapError } from "../src/imap/test-connection.js";

describe("describeImapError", () => {
  it("gives the app-password hint only for Gmail", () => {
    expect(describeImapError({ authenticationFailed: true }, "imap.gmail.com")).toMatch(/app password/);
    expect(describeImapError({ authenticationFailed: true }, "mail.spacemail.com")).toBe("Login failed. Check the username and password.");
  });
  it("maps network errors", () => {
    expect(describeImapError({ code: "ENOTFOUND" }, "x")).toMatch(/not found/);
    expect(describeImapError(new Error("boom"), "x")).toBe("boom");
  });
});
