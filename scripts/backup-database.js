import Database from "better-sqlite3";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const databasePath = path.resolve(process.env.DATABASE_PATH || path.join(root, "backend", "data", "visionservice.db"));
const backupDir = path.resolve(process.env.BACKUP_DIR || path.join(root, "backend", "backups"));
const keyHex = process.env.BACKUP_ENCRYPTION_KEY || "";

if (!/^[0-9a-fA-F]{64}$/.test(keyHex)) {
  console.error("Set BACKUP_ENCRYPTION_KEY to a secret 64-character hexadecimal (32-byte) key.");
  process.exit(1);
}
if (!fs.existsSync(databasePath)) {
  console.error("Database file not found. No backup was created.");
  process.exit(1);
}

fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
const snapshotPath = path.join(backupDir, `.visionservice-${timestamp}.sqlite.snapshot`);
const finalPath = path.join(backupDir, `visionservice-${timestamp}.vbackup`);
const tempEncryptedPath = `${finalPath}.tmp`;

try {
  const db = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    await db.backup(snapshotPath);
  } finally {
    db.close();
  }

  const plaintext = fs.readFileSync(snapshotPath);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const payload = Buffer.concat([Buffer.from("VSBK1"), iv, tag, ciphertext]);

  fs.writeFileSync(tempEncryptedPath, payload, { mode: 0o600, flag: "wx" });
  fs.renameSync(tempEncryptedPath, finalPath);
  console.log(`Encrypted backup created: ${finalPath}`);
} catch (error) {
  console.error("Backup failed:", error.message);
  process.exitCode = 1;
} finally {
  for (const file of [snapshotPath, tempEncryptedPath]) {
    try { fs.rmSync(file, { force: true }); } catch {}
  }
}
