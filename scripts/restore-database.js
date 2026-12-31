import Database from "better-sqlite3";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const [,, backupArg, destinationArg] = process.argv;
const keyHex = process.env.BACKUP_ENCRYPTION_KEY || "";
if (!backupArg || !destinationArg) {
  console.error("Usage: npm run restore:db -- <encrypted-backup.vbackup> <new-database-path>");
  process.exit(1);
}
if (!/^[0-9a-fA-F]{64}$/.test(keyHex)) {
  console.error("Set BACKUP_ENCRYPTION_KEY to the same 64-character hexadecimal key used for backup.");
  process.exit(1);
}

const backupPath = path.resolve(backupArg);
const destinationPath = path.resolve(destinationArg);
if (fs.existsSync(destinationPath)) {
  console.error("Safety stop: destination already exists. Restore to a NEW path; this tool never overwrites a database.");
  process.exit(1);
}
if (!fs.existsSync(backupPath)) {
  console.error("Encrypted backup file not found.");
  process.exit(1);
}

const tempPath = `${destinationPath}.restore-${process.pid}.tmp`;
try {
  const payload = fs.readFileSync(backupPath);
  if (payload.length < 33 || payload.subarray(0, 5).toString() !== "VSBK1") {
    throw new Error("Unrecognized or damaged backup format.");
  }
  const iv = payload.subarray(5, 17);
  const tag = payload.subarray(17, 33);
  const ciphertext = payload.subarray(33);
  const decipher = crypto.createDecipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
  fs.writeFileSync(tempPath, plaintext, { mode: 0o600, flag: "wx" });

  const restored = new Database(tempPath, { readonly: true, fileMustExist: true });
  try {
    const integrity = restored.pragma("integrity_check", { simple: true });
    if (integrity !== "ok") throw new Error(`SQLite integrity check failed: ${integrity}`);
    const tables = restored.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name);
    if (!tables.includes("customers") || !tables.includes("transactions")) {
      throw new Error("Backup does not contain the expected customer and payment tables.");
    }
  } finally {
    restored.close();
  }

  fs.renameSync(tempPath, destinationPath);
  console.log("Restore verified successfully.");
  console.log(`Restored database created at: ${destinationPath}`);
  console.log("The original database was not changed. Verify this file, then point DATABASE_PATH to it during a planned deployment.");
} catch (error) {
  console.error("Restore failed:", error.message);
  process.exitCode = 1;
} finally {
  try { fs.rmSync(tempPath, { force: true }); } catch {}
}
