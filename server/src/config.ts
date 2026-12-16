import { z } from "zod";

const Env = z.object({
  OWNER_TOKEN: z.string().min(32, "OWNER_TOKEN must be at least 32 characters (run scripts/gen-secrets.sh)"),
  SECRET_KEY: z
    .string()
    .refine((v) => Buffer.from(v, "base64").length === 32, "SECRET_KEY must be 32 bytes, base64 (run scripts/gen-secrets.sh)"),
  PORT: z.coerce.number().int().positive().default(8787),
  DATA_DIR: z.string().default("/data"),
});

export type Config = {
  ownerToken: string;
  secretKey: Buffer;
  port: number;
  dataDir: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration:\n${msg}`);
  }
  const e = parsed.data;
  return {
    ownerToken: e.OWNER_TOKEN,
    secretKey: Buffer.from(e.SECRET_KEY, "base64"),
    port: e.PORT,
    dataDir: e.DATA_DIR,
  };
}
