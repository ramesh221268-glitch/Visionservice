# Visionservice customer data protection

## What this adds
- Per-IP login throttles: customer login 8 attempts / 15 minutes; administrator login 5 attempts / 15 minutes.
- Administrator audit history for successful/failed admin sign-ins, sign-outs, and authenticated admin API access/actions. Logs contain route, HTTP method, result code and time only; they do not store passwords, request bodies, or customer personal details.
- AES-256-GCM encrypted SQLite backups.
- A restore utility that decrypts a backup, checks SQLite integrity and required tables, and writes to a **new destination only**. It refuses to overwrite an existing database.

## Required backup secret
Generate a unique 32-byte key on a trusted machine:
```sh
openssl rand -hex 32
```
Set the output as `BACKUP_ENCRYPTION_KEY` in the backend host's secret environment settings. Do not commit it, put it in frontend variables, or send it in chat. Keep a separate copy in an approved password manager; losing it makes backups unrecoverable.

## Backup
Set `DATABASE_PATH` to the live SQLite database path and `BACKUP_DIR` to a protected, persistent storage directory, then run:
```sh
npm run backup:db
```
Schedule this command daily using a scheduler that has access to the same persistent disk as the backend. Keep encrypted backups off the public web root. Retain at least one separate off-host copy. Do not rely on an ephemeral application filesystem.

## Recovery drill
Restore to a new path (never the live database path):
```sh
npm run restore:db -- /secure-backups/visionservice-YYYY-MM-DD.vbackup /tmp/visionservice-recovery.db
```
Check the success message and inspect the recovered database before any cutover. For a real recovery, stop writes, take a fresh copy of the current database and its SQLite WAL state, then deliberately update `DATABASE_PATH` to the verified restored file and restart the service. Never copy a database file while the application is actively writing to it.

## Important deployment requirements
- Set `DATABASE_PATH` to a persistent disk path on the backend host.
- Set `BACKUP_DIR` to a protected directory on persistent storage (or to a secure backup service workflow).
- Set `BACKUP_ENCRYPTION_KEY` as a backend-only secret.
- HTTPS must be enabled at the hosting layer; use production cookie settings only behind HTTPS.
- This code does not automatically create or schedule backups until the host scheduler and persistent storage are configured and verified.
