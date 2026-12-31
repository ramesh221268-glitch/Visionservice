import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import Razorpay from "razorpay";
import Database from "better-sqlite3";
import cookieParser from "cookie-parser";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: path.join(root, ".env") });

const required = ["JWT_SECRET", "ADMIN_USERNAME", "ADMIN_PASSWORD"];
for (const key of required) {
  if (!process.env[key]) {
    console.error(`Missing ${key}. Configure it in the project .env file.`);
    process.exit(1);
  }
}

const app = express();
// The backend runs behind one trusted reverse proxy on the production host.
app.set("trust proxy", 1);
const PORT = Number(process.env.PORT || 5000);
const FRONTEND_URLS = (process.env.FRONTEND_URL || "http://localhost:5173")
  .split(",").map((value) => value.trim()).filter(Boolean);
const JWT_SECRET = process.env.JWT_SECRET;
const COOKIE_NAME = "vision_session";
const isProduction = process.env.NODE_ENV === "production";

const DATABASE_PATH = process.env.DATABASE_PATH ||
  path.join(root, "backend", "data", "visionservice.db");
fs.mkdirSync(path.dirname(DATABASE_PATH), { recursive: true });
const db = new Database(DATABASE_PATH);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

// Additive audit table: does not alter customer or payment records.
db.exec(`
  CREATE TABLE IF NOT EXISTS admin_audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_role TEXT NOT NULL,
    event TEXT NOT NULL,
    method TEXT NOT NULL,
    route TEXT NOT NULL,
    status_code INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_admin_audit_created_at
    ON admin_audit_logs(created_at DESC);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS customers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    mobile TEXT NOT NULL UNIQUE,
    email TEXT,
    password_hash TEXT NOT NULL,
    password_version INTEGER NOT NULL DEFAULT 0,
    must_change_password INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    category TEXT NOT NULL CHECK(category IN ('GOLD','SILVER','1GM GOLD SAVING')),
    amount INTEGER NOT NULL CHECK(amount >= 1 AND amount <= 10000000),
    currency TEXT NOT NULL DEFAULT 'INR',
    paid_amount INTEGER NOT NULL DEFAULT 0 CHECK(paid_amount >= 0 AND paid_amount <= amount),
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','successful','failed')),
    payment_method TEXT NOT NULL DEFAULT 'manual',
    notes TEXT,
    razorpay_order_id TEXT UNIQUE,
    razorpay_payment_id TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(customer_id) REFERENCES customers(id)
  );
`);

// Backward-compatible account/security migrations.
const customerColumns = new Set(db.prepare("PRAGMA table_info(customers)").all().map((c) => c.name));
if (!customerColumns.has("password_version")) db.exec("ALTER TABLE customers ADD COLUMN password_version INTEGER NOT NULL DEFAULT 0");
if (!customerColumns.has("must_change_password")) db.exec("ALTER TABLE customers ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0");
if (!customerColumns.has("is_active")) db.exec("ALTER TABLE customers ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1");

const initialAdminHash = await bcrypt.hash(process.env.ADMIN_PASSWORD, 12);
db.prepare("INSERT OR IGNORE INTO app_settings (key,value) VALUES ('admin_password_hash',?)").run(initialAdminHash);
db.prepare("INSERT OR IGNORE INTO app_settings (key,value) VALUES ('admin_password_version','0')").run();
const getSetting = (key) => db.prepare("SELECT value FROM app_settings WHERE key = ?").get(key)?.value;
const setSetting = (key, value) => db.prepare("INSERT INTO app_settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, String(value));
function writeAuditLog(event, method = "POST", route = "/api/admin/login", statusCode = 200) {
  try {
    db.prepare("INSERT INTO admin_audit_logs (actor_role,event,method,route,status_code) VALUES ('admin',?,?,?,?)")
      .run(event, method, route.slice(0, 180), statusCode);
  } catch (error) {
    console.error("Unable to write admin audit event:", error.message);
  }
}

// Preserve old records while upgrading the payment table for admin-managed payments.
const txCols = db.prepare("PRAGMA table_info(transactions)").all();
const txNames = new Set(txCols.map((c) => c.name));
if (!txNames.has("paid_amount") || txCols.some((c) => c.name === "razorpay_order_id" && c.notnull === 1)) {
  db.exec(`BEGIN;
    CREATE TABLE transactions_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL,
      category TEXT NOT NULL CHECK(category IN ('GOLD','SILVER','1GM GOLD SAVING')),
      amount INTEGER NOT NULL CHECK(amount >= 1 AND amount <= 10000000),
      currency TEXT NOT NULL DEFAULT 'INR',
      paid_amount INTEGER NOT NULL DEFAULT 0 CHECK(paid_amount >= 0 AND paid_amount <= amount),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','successful','failed')),
      payment_method TEXT NOT NULL DEFAULT 'manual', notes TEXT,
      razorpay_order_id TEXT UNIQUE, razorpay_payment_id TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(customer_id) REFERENCES customers(id)
    );
    INSERT INTO transactions_new (id,customer_id,category,amount,currency,paid_amount,status,payment_method,razorpay_order_id,razorpay_payment_id,created_at,updated_at)
    SELECT id,customer_id,category,amount,currency,
      CASE WHEN status='successful' THEN amount ELSE 0 END,
      status,'razorpay',razorpay_order_id,razorpay_payment_id,created_at,created_at FROM transactions;
    DROP TABLE transactions;
    ALTER TABLE transactions_new RENAME TO transactions;
    COMMIT;`);
}

const razorpay = null;

app.use(helmet());
app.use(cors({
  origin: FRONTEND_URLS,
  credentials: true
}));
app.use(express.json({
  limit: "100kb",
  verify: (req, res, buffer) => {
    req.rawBody = buffer;
  }
}));
app.use(cookieParser());
app.use(rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 150,
  standardHeaders: "draft-8",
  legacyHeaders: false
}));

// Dedicated brute-force protection for credential endpoints.
const customerLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many login attempts. Please wait 15 minutes and try again." }
});
const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many administrator login attempts. Please wait 15 minutes and try again." }
});
app.use("/api/auth/login", customerLoginLimiter);
app.use("/api/admin/login", adminLoginLimiter);

const categories = ["GOLD", "SILVER", "1GM GOLD SAVING"];

const registerSchema = z.object({
  name: z.string().trim().min(2).max(100),
  mobile: z.string().trim().regex(/^\+?[0-9]{10,15}$/),
  email: z.union([z.string().email().max(150), z.literal("")]).optional(),
  password: z.string().min(8).max(72)
});

const loginSchema = z.object({
  mobile: z.string().trim().min(10).max(15),
  password: z.string().min(1).max(72)
});

const manualPaymentSchema = z.object({ customerId: z.number().int().positive(), category: z.enum(categories), amount: z.number().int().min(1).max(10000000), paidAmount: z.number().int().min(0).max(10000000), notes: z.string().trim().max(500).optional().default("") }).refine(v => v.paidAmount <= v.amount, { message: "Collected amount cannot exceed total amount." });

function setSession(res, payload) {
  const token = jwt.sign(payload, JWT_SECRET, { expiresIn: "8h" });
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? "none" : "lax",
    maxAge: 8 * 60 * 60 * 1000,
    path: "/"
  });
  return token;
}

function clearSession(res) {
  res.clearCookie(COOKIE_NAME, {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? "none" : "lax",
    path: "/"
  });
}

function readSessionToken(req) {
  const authorization = req.get("authorization") || "";
  const bearer = authorization.match(/^Bearer\s+(.+)$/i);
  return bearer?.[1] || req.cookies?.[COOKIE_NAME] || "";
}

function requireAuth(role, options = {}) {
  return (req, res, next) => {
    try {
      const token = readSessionToken(req);
      if (!token) return res.status(401).json({ error: "Please log in." });

      const session = jwt.verify(token, JWT_SECRET);
      if (session.role !== role) {
        return res.status(403).json({ error: "Access denied." });
      }

      if (role === "admin") {
        if (session.passwordVersion !== Number(getSetting("admin_password_version") || 0)) {
          return res.status(401).json({ error: "Administrator password changed. Please log in again." });
        }
      } else {
        const account = db.prepare("SELECT is_active,password_version,must_change_password FROM customers WHERE id=?").get(session.id);
        if (!account || !account.is_active) return res.status(403).json({ error: "This customer account is inactive. Contact the administrator." });
        if (session.passwordVersion !== account.password_version) return res.status(401).json({ error: "Password changed. Please log in again." });
        if (account.must_change_password && !(options.allowPasswordChange && req.path === "/api/auth/change-password")) {
          return res.status(403).json({ error: "Please change your temporary password to continue.", code: "PASSWORD_CHANGE_REQUIRED" });
        }
      }

      req.session = session;
      if (role === "admin") {
        const auditRoute = (req.originalUrl || req.path).split("?")[0].slice(0, 180);
        res.once("finish", () => writeAuditLog("admin.access", req.method, auditRoute, res.statusCode));
      }
      next();
    } catch {
      return res.status(401).json({ error: "Session expired. Please log in again." });
    }
  };
}

const customerAuth = requireAuth("customer");
const passwordChangeAuth = requireAuth("customer", { allowPasswordChange: true });
const adminAuth = requireAuth("admin");

function publicCustomer(customer) {
  return {
    id: customer.id,
    name: customer.name,
    mobile: customer.mobile,
    email: customer.email,
    createdAt: customer.created_at,
    mustChangePassword: Boolean(customer.must_change_password)
  };
}


// Public, read-only Coimbatore market rates. This route does not read or write the customer database.
app.get("/api/market-rates/coimbatore", async (req, res) => {
  const sourceUrl = "https://www.livechennai.com/gold_silverrate_Coimbatore.asp";
  try {
    const response = await fetch(sourceUrl, {
      headers: { "User-Agent": "Visionservice market-rate reader/1.0" },
      signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) throw new Error("Rate source returned an error.");
    const html = await response.text();
    const clean = (value) => value.replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/gi, " ")
      .replace(/&amp;/gi, "&").replace(/\s+/g, " ").trim();
    const tables = [...html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)].map(m => ({
      text: clean(m[1]),
      rows: [...m[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(row =>
        [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(cell => clean(cell[1]))
      )
    }));
    const datePattern = /^\d{1,2}\/[A-Za-z]{3}\/\d{4}$/;
    const goldTable = tables.find(t => /Pure Gold/i.test(t.text) && /Standard Gold/i.test(t.text));
    const silverTable = tables.find(t => /Ready Silver/i.test(t.text));
    const goldRow = goldTable?.rows.find(row => datePattern.test(row[0] || "") && row.length >= 5);
    const silverRow = silverTable?.rows.find(row => datePattern.test(row[0] || "") && row.length >= 3);
    const number = (value) => {
      const parsed = Number(String(value || "").replace(/,/g, "").replace(/[^0-9.]/g, ""));
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    };
    const publishedDate = goldRow?.[0] || silverRow?.[0] || "";
    const gold24k = number(goldRow?.[1]);
    const gold22k = number(goldRow?.[3]);
    const silver1g = number(silverRow?.[1]);
    const updateMatch = clean(html).match(/Last Update Time:\s*(\d{1,2}\/\d{1,2}\/\d{4}\s+\d{1,2}:\d{2}:\d{2}\s+[AP]M)/i);
    if (!publishedDate || !gold24k || !gold22k || !silver1g) {
      throw new Error("The source page format changed or today's rates are not published.");
    }
    res.set("Cache-Control", "no-store");
    res.json({
      city: "Coimbatore",
      gold24k,
      gold22k,
      silver1g,
      silver10g: silver1g * 10,
      silver100g: silver1g * 100,
      silver1kg: silver1g * 1000,
      publishedDate,
      lastUpdated: updateMatch?.[1] || publishedDate,
      sourceName: "Live Chennai",
      sourceUrl
    });
  } catch (error) {
    res.status(503).json({ error: error.message || "Coimbatore rates are temporarily unavailable." });
  }
});

app.get("/api/health", (req, res) => {
  res.json({ status: "ok", service: "Vision Services API" });
});

// Customer registration
app.post("/api/auth/register", async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Check your name, mobile, email and password." });
  }

  const { name, mobile, email, password } = parsed.data;
  try {
    const hash = await bcrypt.hash(password, 12);
    const result = db.prepare(`
      INSERT INTO customers (name, mobile, email, password_hash)
      VALUES (?, ?, ?, ?)
    `).run(name, mobile, email || null, hash);

    const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(result.lastInsertRowid);
    const token = setSession(res, { id: customer.id, role: "customer", passwordVersion: customer.password_version, mustChangePassword: false });
    res.status(201).json({ token, customer: publicCustomer(customer) });
  } catch (error) {
    if (String(error.code).includes("SQLITE_CONSTRAINT")) {
      return res.status(409).json({ error: "This mobile number is already registered." });
    }
    console.error(error);
    res.status(500).json({ error: "Registration failed." });
  }
});

// Customer login
app.post("/api/auth/login", async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter a valid mobile and password." });

  const customer = db.prepare("SELECT * FROM customers WHERE mobile = ?").get(parsed.data.mobile);
  if (!customer || !customer.is_active || !(await bcrypt.compare(parsed.data.password, customer.password_hash))) {
    return res.status(401).json({ error: "Invalid mobile number or password." });
  }

  const token = setSession(res, { id: customer.id, role: "customer", passwordVersion: customer.password_version, mustChangePassword: Boolean(customer.must_change_password) });
  res.json({ token, customer: publicCustomer(customer) });
});

// Separate administrator login
app.post("/api/admin/login", async (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== "string" || typeof password !== "string") {
    return res.status(400).json({ error: "Enter administrator credentials." });
  }

  const usernameMatches = username.trim() === process.env.ADMIN_USERNAME.trim();
  const passwordMatches = await bcrypt.compare(password, getSetting("admin_password_hash"));

  if (!usernameMatches || !passwordMatches) {
    writeAuditLog("admin.login.failed", "POST", "/api/admin/login", 401);
    return res.status(401).json({ error: "Invalid administrator credentials." });
  }

  writeAuditLog("admin.login.success", "POST", "/api/admin/login", 200);
  const token = setSession(res, { role: "admin", passwordVersion: Number(getSetting("admin_password_version") || 0) });
  res.json({ token, message: "Administrator login successful." });
});

app.get("/api/auth/me", (req, res) => {
  try {
    const token = readSessionToken(req);
    if (!token) return res.json({ authenticated: false });

    const session = jwt.verify(token, JWT_SECRET);
    if (session.role === "admin") {
      if (session.passwordVersion !== Number(getSetting("admin_password_version") || 0)) return res.json({ authenticated: false });
      return res.json({ authenticated: true, role: "admin" });
    }

    const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(session.id);
    if (!customer || !customer.is_active || session.passwordVersion !== customer.password_version) return res.json({ authenticated: false });

    res.json({ authenticated: true, role: "customer", customer: publicCustomer(customer), mustChangePassword: Boolean(customer.must_change_password) });
  } catch {
    res.json({ authenticated: false });
  }
});

app.post("/api/auth/logout", (req, res) => {
  try {
    const token = readSessionToken(req);
    if (token && jwt.verify(token, JWT_SECRET).role === "admin") {
      writeAuditLog("admin.logout", "POST", "/api/auth/logout", 200);
    }
  } catch { /* Expired sessions are simply cleared. */ }
  clearSession(res);
  res.json({ message: "Logged out." });
});


// Password changes: current password is always required; successful changes revoke older sessions.
const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1).max(72),
  newPassword: z.string().min(8).max(72)
});
app.post("/api/auth/change-password", passwordChangeAuth, async (req, res) => {
  const parsed = passwordChangeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "New password must contain at least 8 characters." });
  const customer = db.prepare("SELECT * FROM customers WHERE id=?").get(req.session.id);
  if (!customer || !(await bcrypt.compare(parsed.data.currentPassword, customer.password_hash))) {
    return res.status(401).json({ error: "Current password is incorrect." });
  }
  const hash = await bcrypt.hash(parsed.data.newPassword, 12);
  db.prepare("UPDATE customers SET password_hash=?,password_version=password_version+1,must_change_password=0 WHERE id=?").run(hash, customer.id);
  const updated = db.prepare("SELECT password_version FROM customers WHERE id=?").get(customer.id);
  const token = setSession(res, { id: customer.id, role: "customer", passwordVersion: updated.password_version, mustChangePassword: false });
  res.json({ token, message: "Password changed successfully." });
});

app.post("/api/admin/change-password", adminAuth, async (req, res) => {
  const parsed = passwordChangeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "New password must contain at least 8 characters." });
  if (!(await bcrypt.compare(parsed.data.currentPassword, getSetting("admin_password_hash")))) {
    return res.status(401).json({ error: "Current administrator password is incorrect." });
  }
  const hash = await bcrypt.hash(parsed.data.newPassword, 12);
  setSetting("admin_password_hash", hash);
  const version = Number(getSetting("admin_password_version") || 0) + 1;
  setSetting("admin_password_version", version);
  const token = setSession(res, { role: "admin", passwordVersion: version });
  res.json({ token, message: "Administrator password changed successfully." });
});

// Admin reset creates a one-time temporary password; the customer must replace it at next login.
app.post("/api/admin/customers/:id/reset-password", adminAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid customer." });
  const customer = db.prepare("SELECT id,is_active FROM customers WHERE id=?").get(id);
  if (!customer) return res.status(404).json({ error: "Customer not found." });
  if (!customer.is_active) return res.status(409).json({ error: "Reactivate this customer before resetting the password." });
  const temporaryPassword = crypto.randomBytes(9).toString("base64url");
  const hash = await bcrypt.hash(temporaryPassword, 12);
  db.prepare("UPDATE customers SET password_hash=?,password_version=password_version+1,must_change_password=1 WHERE id=?").run(hash,id);
  res.json({ temporaryPassword, message: "Temporary password generated. Share it securely with the customer; it will be shown only once." });
});

// Customer can see only their own transactions
app.get("/api/customer/transactions", customerAuth, (req, res) => {
  const transactions = db.prepare(`
    SELECT id, category, amount, paid_amount AS paidAmount, currency, status, payment_method AS paymentMethod, notes, created_at AS createdAt
    FROM transactions
    WHERE customer_id = ?
    ORDER BY id DESC
  `).all(req.session.id);

  res.json({ transactions });
});

// Gateway disabled: customers have read-only access to payment records.
app.post("/api/payments/create-order", customerAuth, (req,res) => res.status(403).json({ error: "Payments are managed by the administrator only." }));
app.post("/api/payments/verify", customerAuth, (req,res) => res.status(403).json({ error: "Payments are managed by the administrator only." }));
app.post("/api/payments/webhook", (req,res) => res.status(410).json({ error: "Payment gateway is disabled." }));

// Admin can see all customers and transactions
app.post("/api/admin/transactions", adminAuth, (req,res) => {
  const parsed = manualPaymentSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid payment details." });
  const { customerId, category, amount, paidAmount, notes } = parsed.data;
  if (!db.prepare("SELECT id FROM customers WHERE id = ? AND is_active = 1").get(customerId)) return res.status(404).json({ error: "Active customer not found." });
  const status = paidAmount >= amount ? "successful" : "pending";
  const result = db.prepare("INSERT INTO transactions (customer_id,category,amount,paid_amount,status,payment_method,notes) VALUES (?,?,?,?,?,'manual',?)").run(customerId,category,amount,paidAmount,status,notes || null);
  res.status(201).json({ id: result.lastInsertRowid, message: "Payment record created." });
});

app.delete("/api/admin/transactions/:id", adminAuth, (req,res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid payment record." });
  const result = db.prepare("DELETE FROM transactions WHERE id=?").run(id);
  if (!result.changes) return res.status(404).json({ error: "Payment record not found." });
  res.json({ message: "Payment record deleted." });
});

app.patch("/api/admin/transactions/:id", adminAuth, (req,res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid payment record." });
  const parsed = manualPaymentSchema.omit({ customerId: true }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid payment details." });
  if (!db.prepare("SELECT id FROM transactions WHERE id = ?").get(id)) return res.status(404).json({ error: "Payment record not found." });
  const { category, amount, paidAmount, notes } = parsed.data;
  const status = paidAmount >= amount ? "successful" : "pending";
  db.prepare("UPDATE transactions SET category=?,amount=?,paid_amount=?,status=?,payment_method='manual',notes=?,razorpay_order_id=NULL,razorpay_payment_id=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(category,amount,paidAmount,status,notes || null,id);
  res.json({ message: "Payment record updated." });
});

app.get("/api/admin/customers", adminAuth, (req, res) => {
  const customers = db.prepare(`
    SELECT id, name, mobile, email, is_active AS isActive, created_at AS createdAt
    FROM customers ORDER BY id DESC
  `).all();
  res.json({ customers });
});


// Account controls: deactivation is reversible; permanent deletion removes the customer's linked payment history.
app.patch("/api/admin/customers/:id/status", adminAuth, (req,res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid customer." });
  if (typeof req.body?.active !== "boolean") return res.status(400).json({ error: "Choose an account status." });
  const result = db.prepare("UPDATE customers SET is_active=? WHERE id=?").run(req.body.active ? 1 : 0,id);
  if (!result.changes) return res.status(404).json({ error: "Customer not found." });
  res.json({ message: req.body.active ? "Customer account reactivated." : "Customer account deactivated." });
});

app.delete("/api/admin/customers/:id", adminAuth, (req,res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid customer." });
  if (req.body?.confirmText !== `DELETE CUSTOMER ${id}`) {
    return res.status(400).json({ error: `Type DELETE CUSTOMER ${id} to permanently delete this customer and their payment history.` });
  }
  const remove = db.transaction(() => {
    const customer = db.prepare("SELECT id,is_active FROM customers WHERE id=?").get(id);
    if (!customer) return false;
    if (customer.is_active) throw new Error("Deactivate the customer before permanent deletion.");
    db.prepare("DELETE FROM transactions WHERE customer_id=?").run(id);
    db.prepare("DELETE FROM customers WHERE id=?").run(id);
    return true;
  });
  if (!remove()) return res.status(404).json({ error: "Customer not found." });
  res.json({ message: "Customer and associated payment history permanently deleted." });
});

app.get("/api/admin/transactions", adminAuth, (req, res) => {
  const transactions = db.prepare(`
    SELECT t.id, t.category, t.amount, t.paid_amount AS paidAmount, t.currency, t.status, t.payment_method AS paymentMethod, t.notes, t.created_at AS createdAt,
           c.id AS customerId, c.name AS customerName, c.mobile AS customerMobile
    FROM transactions t
    JOIN customers c ON c.id = t.customer_id
    ORDER BY t.id DESC
  `).all();
  res.json({ transactions });
});

app.get("/api/admin/audit-logs", adminAuth, (req, res) => {
  const requested = Number(req.query.limit || 100);
  const limit = Number.isFinite(requested) ? Math.min(200, Math.max(1, Math.floor(requested))) : 100;
  const logs = db.prepare(`
    SELECT id, event, method, route, status_code AS statusCode, created_at AS createdAt
    FROM admin_audit_logs
    ORDER BY id DESC
    LIMIT ?
  `).all(limit);
  res.set("Cache-Control", "no-store");
  res.json({ logs });
});

app.get("/api/admin/summary", adminAuth, (req, res) => {
  const customers = db.prepare("SELECT COUNT(*) AS total FROM customers").get().total;
  const totals = db.prepare(`
    SELECT
      COUNT(*) AS totalTransactions,
      COALESCE(SUM(paid_amount), 0) AS successfulAmount,
      SUM(CASE WHEN status = 'successful' THEN 1 ELSE 0 END) AS successfulCount,
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pendingCount,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failedCount
    FROM transactions
  `).get();

  res.json({ customers, ...totals });
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: "Unexpected server error." });
});

app.listen(PORT, () => {
  console.log(`Vision Services API running at http://localhost:${PORT}`);
  console.log(`Frontend origins: ${FRONTEND_URLS.join(", ")}`);
  console.log("Payment mode: administrator-managed manual records.");
});
