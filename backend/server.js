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
const PORT = Number(process.env.PORT || 5000);
const FRONTEND_URLS = (process.env.FRONTEND_URL || "http://localhost:5173")
  .split(",").map((value) => value.trim()).filter(Boolean);
const JWT_SECRET = process.env.JWT_SECRET;
const ADMIN_PASSWORD_HASH = await bcrypt.hash(process.env.ADMIN_PASSWORD, 12);
const COOKIE_NAME = "vision_session";
const isProduction = process.env.NODE_ENV === "production";

const DATABASE_PATH = process.env.DATABASE_PATH ||
  path.join(root, "backend", "data", "visionservice.db");
fs.mkdirSync(path.dirname(DATABASE_PATH), { recursive: true });
const db = new Database(DATABASE_PATH);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS customers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    mobile TEXT NOT NULL UNIQUE,
    email TEXT,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS admin_audit_log (\n    id INTEGER PRIMARY KEY AUTOINCREMENT,\n    admin_username TEXT NOT NULL,\n    action TEXT NOT NULL,\n    entity_type TEXT NOT NULL,\n    entity_id INTEGER NOT NULL,\n    details TEXT NOT NULL,\n    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP\n  );\n\n  CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    category TEXT NOT NULL CHECK(category IN ('GOLD','SILVER','1GM GOLD SAVING')),
    amount INTEGER NOT NULL CHECK(amount >= 500 AND amount <= 100000),
    currency TEXT NOT NULL DEFAULT 'INR',
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK(status IN ('pending','successful','failed')),
    razorpay_order_id TEXT NOT NULL UNIQUE,
    razorpay_payment_id TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(customer_id) REFERENCES customers(id)
  );
`);

const razorpay = process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET
  ? new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET
    })
  : null;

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

const paymentSchema = z.object({
  category: z.enum(categories),
  amount: z.number().int().min(500).max(100000)
});

const verifySchema = z.object({
  orderId: z.string().min(1),
  paymentId: z.string().min(1),
  signature: z.string().min(1)
});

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

function requireAuth(role) {
  return (req, res, next) => {
    try {
      const token = readSessionToken(req);
      if (!token) return res.status(401).json({ error: "Please log in." });

      const session = jwt.verify(token, JWT_SECRET);
      if (session.role !== role) {
        return res.status(403).json({ error: "Access denied." });
      }

      req.session = session;
      next();
    } catch {
      return res.status(401).json({ error: "Session expired. Please log in again." });
    }
  };
}

const customerAuth = requireAuth("customer");
const adminAuth = requireAuth("admin");

function safeEqualHex(a, b) {
  if (!/^[a-f0-9]+$/i.test(a) || !/^[a-f0-9]+$/i.test(b)) return false;
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function publicCustomer(customer) {
  return {
    id: customer.id,
    name: customer.name,
    mobile: customer.mobile,
    email: customer.email,
    createdAt: customer.created_at
  };
}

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
    const token = setSession(res, { id: customer.id, role: "customer" });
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
  if (!customer || customer.is_active === 0 || !(await bcrypt.compare(parsed.data.password, customer.password_hash))) {
    return res.status(401).json({ error: "Invalid mobile number or password." });
  }

  const token = setSession(res, { id: customer.id, role: "customer" });
  res.json({ token, customer: publicCustomer(customer) });
});

// Separate administrator login
app.post("/api/admin/login", async (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== "string" || typeof password !== "string") {
    return res.status(400).json({ error: "Enter administrator credentials." });
  }

  const usernameMatches = username.trim() === process.env.ADMIN_USERNAME.trim();
  const passwordMatches = await bcrypt.compare(password, ADMIN_PASSWORD_HASH);

  if (!usernameMatches || !passwordMatches) {
    return res.status(401).json({ error: "Invalid administrator credentials." });
  }

  const token = setSession(res, { role: "admin", username: username.trim() });
  res.json({ token, message: "Administrator login successful." });
});

app.get("/api/auth/me", (req, res) => {
  try {
    const token = readSessionToken(req);
    if (!token) return res.json({ authenticated: false });

    const session = jwt.verify(token, JWT_SECRET);
    if (session.role === "admin") return res.json({ authenticated: true, role: "admin" });

    const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(session.id);
    if (!customer) return res.json({ authenticated: false });

    res.json({ authenticated: true, role: "customer", customer: publicCustomer(customer) });
  } catch {
    res.json({ authenticated: false });
  }
});

app.post("/api/auth/logout", (req, res) => {
  clearSession(res);
  res.json({ message: "Logged out." });
});

// Customer can see only their own transactions
app.get("/api/customer/transactions", customerAuth, (req, res) => {
  const transactions = db.prepare(`
    SELECT id, category, amount, currency, status,
           razorpay_order_id AS orderId,
           razorpay_payment_id AS paymentId, created_at AS createdAt
    FROM transactions
    WHERE customer_id = ?
    ORDER BY id DESC
  `).all(req.session.id);

  res.json({ transactions });
});

// Create Razorpay order
app.post("/api/payments/create-order", customerAuth, async (req, res) => {
  const parsed = paymentSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Choose a category and an amount from ₹500 to ₹1,00,000." });
  }
  if (!razorpay) {
    return res.status(503).json({ error: "Razorpay test credentials have not been configured." });
  }

  try {
    const { category, amount } = parsed.data;
    const receipt = `vs_${crypto.randomBytes(12).toString("hex")}`;
    const order = await razorpay.orders.create({
      amount: amount * 100,
      currency: "INR",
      receipt,
      notes: {
        customerId: String(req.session.id),
        category
      }
    });

    db.prepare(`
      INSERT INTO transactions (customer_id, category, amount, razorpay_order_id)
      VALUES (?, ?, ?, ?)
    `).run(req.session.id, category, amount, order.id);

    res.status(201).json({
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId: process.env.RAZORPAY_KEY_ID
    });
  } catch (error) {
    console.error("Order creation error:", error);
    res.status(500).json({ error: "Unable to create payment order." });
  }
});

// Verify payment signature and confirm captured status with Razorpay
app.post("/api/payments/verify", customerAuth, async (req, res) => {
  const parsed = verifySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid payment verification details." });
  if (!razorpay) return res.status(503).json({ error: "Payment gateway is not configured." });

  const { orderId, paymentId, signature } = parsed.data;
  const transaction = db.prepare(`
    SELECT * FROM transactions WHERE razorpay_order_id = ? AND customer_id = ?
  `).get(orderId, req.session.id);

  if (!transaction) return res.status(404).json({ error: "Payment order not found." });

  const expected = crypto
    .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");

  if (!safeEqualHex(expected, signature)) {
    return res.status(400).json({ error: "Payment signature verification failed." });
  }

  try {
    const payment = await razorpay.payments.fetch(paymentId);
    if (
      payment.order_id !== orderId ||
      payment.amount !== transaction.amount * 100 ||
      payment.currency !== transaction.currency
    ) {
      return res.status(400).json({ error: "Payment details do not match this order." });
    }

    const status = transaction.status === "successful" ? "successful" :
      payment.status === "captured" ? "successful" :
      payment.status === "failed" ? "failed" : "pending";

    db.prepare(`
      UPDATE transactions
      SET status = ?, razorpay_payment_id = ?
      WHERE id = ? AND status != 'successful'
    `).run(status, paymentId, transaction.id);

    res.json({ status, message: status === "successful" ? "Payment confirmed." : "Payment is not yet captured." });
  } catch (error) {
    console.error("Payment verification error:", error);
    res.status(502).json({ error: "Could not confirm payment with Razorpay. Check transaction status again later." });
  }
});

// Razorpay webhook: configure this URL in Razorpay dashboard
app.post("/api/payments/webhook", (req, res) => {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  const signature = req.headers["x-razorpay-signature"];

  if (!secret || !signature || !req.rawBody) {
    return res.status(400).json({ error: "Webhook configuration or signature missing." });
  }

  const expected = crypto.createHmac("sha256", secret).update(req.rawBody).digest("hex");
  if (!safeEqualHex(expected, signature)) {
    return res.status(400).json({ error: "Invalid webhook signature." });
  }

  const event = req.body?.event;
  const payment = req.body?.payload?.payment?.entity;

  if (payment?.order_id && payment?.id) {
    const transaction = db.prepare(`
      SELECT id, amount, currency, status
      FROM transactions
      WHERE razorpay_order_id = ?
    `).get(payment.order_id);

    const paymentMatches =
      transaction &&
      payment.amount === transaction.amount * 100 &&
      payment.currency === transaction.currency;

    if (paymentMatches && event === "payment.captured") {
      db.prepare(`
        UPDATE transactions
        SET status = 'successful', razorpay_payment_id = ?
        WHERE id = ? AND status != 'successful'
      `).run(payment.id, transaction.id);
    } else if (paymentMatches && event === "payment.failed") {
      db.prepare(`
        UPDATE transactions
        SET status = 'failed', razorpay_payment_id = ?
        WHERE id = ? AND status != 'successful'
      `).run(payment.id, transaction.id);
    } else if (!paymentMatches) {
      console.warn("Webhook ignored: payment does not match a stored order.");
    }
  }

  res.json({ received: true });
});


// Admin safeguards: a timestamped SQLite backup is made before each mutation.
const adminBackupDir = path.join(path.dirname(DATABASE_PATH), "admin-backups");
async function createAdminBackup() {
  fs.mkdirSync(adminBackupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = path.join(adminBackupDir, `visionservice-admin-${stamp}.db`);
  await db.backup(backupPath);
  return backupPath;
}
function recordAdminAudit(req, action, entityType, entityId, details) {
  db.prepare(`
    INSERT INTO admin_audit_log (admin_username, action, entity_type, entity_id, details)
    VALUES (?, ?, ?, ?, ?)
  `).run(req.session.username || "admin", action, entityType, entityId, JSON.stringify(details));
}
const customerAdminSchema = z.object({
  name: z.string().trim().min(2).max(100),
  mobile: z.string().trim().regex(/^\\+?[0-9]{10,15}$/),
  email: z.union([z.string().email().max(150), z.literal("")]).optional()
});
app.patch("/api/admin/customers/:id", adminAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid customer ID." });
  const parsed = customerAdminSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Check customer name, mobile and email." });
  const existing = db.prepare("SELECT id, name, mobile, email FROM customers WHERE id = ?").get(id);
  if (!existing) return res.status(404).json({ error: "Customer not found." });
  const next = { name: parsed.data.name, mobile: parsed.data.mobile, email: parsed.data.email || null };
  try {
    const backupPath = await createAdminBackup();
    db.prepare("UPDATE customers SET name = ?, mobile = ?, email = ? WHERE id = ?").run(next.name, next.mobile, next.email, id);
    recordAdminAudit(req, "EDIT", "customer", id, { before: existing, after: next, backup: path.basename(backupPath) });
    res.json({ message: "Customer details updated. Existing payment history is preserved." });
  } catch (error) {
    if (String(error.code || "").includes("SQLITE_CONSTRAINT")) return res.status(409).json({ error: "Mobile number is already registered." });
    console.error(error); res.status(500).json({ error: "Customer update failed." });
  }
});
app.patch("/api/admin/customers/:id/active", adminAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0 || typeof req.body?.isActive !== "boolean") return res.status(400).json({ error: "Provide a valid customer ID and isActive boolean." });
  const existing = db.prepare("SELECT id, is_active AS isActive FROM customers WHERE id = ?").get(id);
  if (!existing) return res.status(404).json({ error: "Customer not found." });
  if (existing.isActive === Number(req.body.isActive)) return res.json({ message: "No change required." });
  try {
    const backupPath = await createAdminBackup();
    db.prepare("UPDATE customers SET is_active = ? WHERE id = ?").run(req.body.isActive ? 1 : 0, id);
    recordAdminAudit(req, req.body.isActive ? "ACTIVATE" : "DEACTIVATE", "customer", id, { before: existing.isActive, after: req.body.isActive, backup: path.basename(backupPath) });
    res.json({ message: req.body.isActive ? "Customer account activated." : "Customer account deactivated." });
  } catch (error) {
    console.error(error); res.status(500).json({ error: "Customer account status update failed." });
  }
});
app.get("/api/admin/audit", adminAuth, (req, res) => {
  const logs = db.prepare("SELECT id, admin_username AS adminUsername, action, entity_type AS entityType, entity_id AS entityId, details, created_at AS createdAt FROM admin_audit_log ORDER BY id DESC LIMIT 200").all();
  res.json({ logs });
});
\n// Admin can see all customers and transactions
app.get("/api/admin/customers", adminAuth, (req, res) => {
  const customers = db.prepare(`
    SELECT id, name, mobile, email, created_at AS createdAt
    FROM customers ORDER BY id DESC
  `).all();
  res.json({ customers });
});

app.get("/api/admin/transactions", adminAuth, (req, res) => {
  const transactions = db.prepare(`
    SELECT t.id, t.category, t.amount, t.currency, t.status,
           t.razorpay_order_id AS orderId,
           t.razorpay_payment_id AS paymentId,
           t.created_at AS createdAt,
           c.id AS customerId, c.name AS customerName, c.mobile AS customerMobile
    FROM transactions t
    JOIN customers c ON c.id = t.customer_id
    ORDER BY t.id DESC
  `).all();
  res.json({ transactions });
});

app.get("/api/admin/summary", adminAuth, (req, res) => {
  const customers = db.prepare("SELECT COUNT(*) AS total FROM customers").get().total;
  const totals = db.prepare(`
    SELECT
      COUNT(*) AS totalTransactions,
      COALESCE(SUM(CASE WHEN status = 'successful' THEN amount ELSE 0 END), 0) AS successfulAmount,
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
  console.log(`Razorpay configured: ${Boolean(razorpay)}`);
});
