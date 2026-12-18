import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Store, type Crypt } from "./store";

const fake = (on = true): Crypt => ({
  available: async () => on,
  encrypt: async (s) => Buffer.from([...Buffer.from(s)].map((b) => b ^ 0x5a)),
  decrypt: async (b) => ({ result: Buffer.from([...b].map((x) => x ^ 0x5a)).toString(), shouldReEncrypt: false }),
});
const file = () => join(mkdtempSync(join(tmpdir(), "hk-")), "settings.json");

describe("store", () => {
  it("never writes the key in plain text, and reads it back", async () => {
    const f = file();
    await (await Store.open(f, fake())).setAccount("https://mail.example.com", "secret-key-123");
    expect(readFileSync(f, "utf8")).not.toContain("secret-key-123");
    const again = await Store.open(f, fake());
    expect(again.server).toBe("https://mail.example.com");
    expect(again.key()).toBe("secret-key-123");
  });
  it("keeps the key in memory only when there's no keychain", async () => {
    const f = file();
    const s = await Store.open(f, fake(false));
    await s.setAccount("https://mail.example.com", "k");
    expect(s.keychain).toBe(false);
    expect(s.key()).toBe("k");
    expect(readFileSync(f, "utf8")).not.toContain('"key"');
    expect((await Store.open(f, fake(false))).key()).toBeNull();
  });
  it("sign out forgets the key but keeps the server", async () => {
    const f = file();
    const s = await Store.open(f, fake());
    await s.setAccount("https://mail.example.com", "k");
    s.signOut();
    expect((await Store.open(f, fake())).key()).toBeNull();
    expect((await Store.open(f, fake())).server).toBe("https://mail.example.com");
  });
});
