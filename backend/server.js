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
  if (!customer || !(await bcrypt.compare(parsed.data.password, customer.password_hash))) {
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

  const token = setSession(res, { role: "admin" });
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
  if (!db.prepare("SELECT id FROM customers WHERE id = ?").get(customerId)) return res.status(404).json({ error: "Customer not found." });
  const status = paidAmount >= amount ? "successful" : "pending";
  const result = db.prepare("INSERT INTO transactions (customer_id,category,amount,paid_amount,status,payment_method,notes) VALUES (?,?,?,?,?,'manual',?)").run(customerId,category,amount,paidAmount,status,notes || null);
  res.status(201).json({ id: result.lastInsertRowid, message: "Payment record created." });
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
    SELECT id, name, mobile, email, created_at AS createdAt
    FROM customers ORDER BY id DESC
  `).all();
  res.json({ customers });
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
