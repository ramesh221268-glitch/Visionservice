import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "visionservice-security-test-"));
const databasePath = path.join(temp, "source.db");
const backupDir = path.join(temp, "backups");
const restoredPath = path.join(temp, "restored", "recovered.db");
const key = crypto.randomBytes(32).toString("hex");
const env = { ...process.env, DATABASE_PATH: databasePath, BACKUP_DIR: backupDir, BACKUP_ENCRYPTION_KEY: key };

try {
  const source = new Database(databasePath);
  source.exec("CREATE TABLE customers(id INTEGER PRIMARY KEY, name TEXT); CREATE TABLE transactions(id INTEGER PRIMARY KEY, customer_id INTEGER);");
  source.prepare("INSERT INTO customers(id,name) VALUES(1,?)").run("Backup Test Customer");
  source.prepare("INSERT INTO transactions(id,customer_id) VALUES(1,1)").run();
  source.close();

  const backup = spawnSync(process.execPath, [path.join(root, "scripts", "backup-database.js")], { env, encoding: "utf8" });
  assert.equal(backup.status, 0, `Backup command failed: ${backup.stderr}`);
  const backupFiles = fs.readdirSync(backupDir).filter((name) => name.endsWith(".vbackup"));
  assert.equal(backupFiles.length, 1, "Expected one encrypted backup file.");
  const encrypted = fs.readFileSync(path.join(backupDir, backupFiles[0]));
  assert.equal(encrypted.subarray(0, 5).toString(), "VSBK1");
  assert.ok(!encrypted.includes(Buffer.from("Backup Test Customer")), "Backup must not expose plaintext customer data.");

  const restore = spawnSync(process.execPath, [path.join(root, "scripts", "restore-database.js"), path.join(backupDir, backupFiles[0]), restoredPath], { env, encoding: "utf8" });
  assert.equal(restore.status, 0, `Restore command failed: ${restore.stderr}`);
  const recovered = new Database(restoredPath, { readonly: true });
  assert.equal(recovered.prepare("SELECT name FROM customers WHERE id=1").get().name, "Backup Test Customer");
  assert.equal(recovered.prepare("SELECT COUNT(*) AS count FROM transactions").get().count, 1);
  assert.equal(recovered.pragma("integrity_check", { simple: true }), "ok");
  recovered.close();

  const overwriteAttempt = spawnSync(process.execPath, [path.join(root, "scripts", "restore-database.js"), path.join(backupDir, backupFiles[0]), restoredPath], { env, encoding: "utf8" });
  assert.notEqual(overwriteAttempt.status, 0, "Restore must refuse to overwrite an existing database.");
  console.log("Security backup/restore test passed.");
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
