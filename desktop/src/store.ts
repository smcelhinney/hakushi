// Settings saved in the app's data folder. The owner key is encrypted with the OS keychain (safeStorage) before it touches disk.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type Bounds = { x?: number; y?: number; width: number; height: number; maximized?: boolean };
export type Saved = { server?: string; key?: string /* base64 ciphertext */; bounds?: Bounds };

/** What encrypts the key: Electron's safeStorage in the app, a fake in tests. */
export type Crypt = {
  available(): Promise<boolean>;
  encrypt(s: string): Promise<Buffer>;
  decrypt(b: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
};

export class Store {
  private data: Saved;
  /** The decrypted key for this run. Without a keychain it lives only here. */
  private cachedKey: string | null = null;
  /** Whether the OS keychain can hold the key between runs. */
  keychain = false;

  private constructor(private file: string, private crypt: Crypt) {
    try {
      this.data = JSON.parse(readFileSync(file, "utf8")) as Saved;
    } catch {
      this.data = {};
    }
  }

  static async open(file: string, crypt: Crypt): Promise<Store> {
    const s = new Store(file, crypt);
    s.keychain = await crypt.available().catch(() => false);
    if (s.data.key && s.keychain) {
      try {
        const { result, shouldReEncrypt } = await crypt.decrypt(Buffer.from(s.data.key, "base64"));
        s.cachedKey = result;
        if (shouldReEncrypt) {
          s.data.key = (await crypt.encrypt(result)).toString("base64");
          s.write();
        }
      } catch {
        /* keychain entry gone or changed: ask again */
      }
    }
    return s;
  }

  get server() {
    return this.data.server ?? null;
  }
  get bounds() {
    return this.data.bounds ?? null;
  }

  key(): string | null {
    return this.cachedKey;
  }

  /** Save the server and key: encrypted on disk when there's a keychain, otherwise in memory for this run only. */
  async setAccount(server: string, key: string): Promise<void> {
    this.data.server = server;
    this.cachedKey = key;
    if (this.keychain) this.data.key = (await this.crypt.encrypt(key)).toString("base64");
    else delete this.data.key;
    this.write();
  }

  /** Forget the key; keep the server address so signing back in is quick. */
  signOut() {
    delete this.data.key;
    this.cachedKey = null;
    this.write();
  }

  setBounds(b: Bounds) {
    this.data.bounds = b;
    this.write();
  }

  private write() {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}
