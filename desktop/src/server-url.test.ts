import { describe, expect, it } from "vitest";
import { isPrivateHost, normaliseServer } from "./server-url";

describe("server address", () => {
  it("adds https for internet hosts and http for LAN ones", () => {
    expect(normaliseServer("mail.example.com")).toEqual({ origin: "https://mail.example.com" });
    expect(normaliseServer("mail.example.com/#/inbox")).toEqual({ origin: "https://mail.example.com" });
    expect(normaliseServer("192.168.1.20:8787")).toEqual({ origin: "http://192.168.1.20:8787" });
    expect(normaliseServer("hakushi.local:8787/")).toEqual({ origin: "http://hakushi.local:8787" });
    expect(normaliseServer(" https://Mail.Example.com/ ")).toEqual({ origin: "https://mail.example.com" });
  });
  it("refuses plain http on the internet and odd input", () => {
    expect(normaliseServer("http://mail.example.com")).toMatchObject({ error: expect.stringContaining("https://") });
    expect(normaliseServer("ftp://x.example.com")).toMatchObject({ error: expect.any(String) });
    expect(normaliseServer("https://user:pw@mail.example.com")).toMatchObject({ error: expect.any(String) });
    expect(normaliseServer("")).toMatchObject({ error: expect.any(String) });
  });
  it("recognises private hosts", () => {
    for (const h of ["localhost", "127.0.0.1", "10.0.0.5", "172.20.1.1", "192.168.0.10", "100.100.1.1", "[::1]", "box.local"]) expect(isPrivateHost(h)).toBe(true);
    for (const h of ["8.8.8.8", "172.32.0.1", "example.com", "192.169.1.1"]) expect(isPrivateHost(h)).toBe(false);
  });
});
