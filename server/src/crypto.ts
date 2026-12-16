import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// AES-256-GCM. Stored format: "v1.<iv>.<tag>.<ciphertext>" (each part base64url).
const VERSION = "v1";

export type Vault = {
  encrypt(plain: string): string;
  decrypt(stored: string): string;
};

export function createVault(key: Buffer): Vault {
  if (key.length !== 32) throw new Error("Vault key must be 32 bytes");
  return {
    encrypt(plain) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [VERSION, iv, tag, ct].map((p) => (typeof p === "string" ? p : p.toString("base64url"))).join(".");
    },
    decrypt(stored) {
      const [v, iv, tag, ct] = stored.split(".");
      if (v !== VERSION || !iv || !tag || ct === undefined) throw new Error("Unrecognised secret format");
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
    },
  };
}
