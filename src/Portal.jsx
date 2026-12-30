import React, { useEffect, useState } from "react";
import BrandLogo from "./components/BrandLogo.jsx";
import {
  Alert, Box, Button, Card, CardContent, Chip, Container,
  Divider, Grid, MenuItem, Paper, Stack, Table, TableBody,
  TableCell, TableHead, TableRow, TextField, Typography
} from "@mui/material";

const categories = ["GOLD", "SILVER", "1GM GOLD SAVING"];
const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/+$/, "");
const SESSION_TOKEN_KEY = "vision_session_token";

async function api(path, options = {}) {
  const token = sessionStorage.getItem(SESSION_TOKEN_KEY);
  const headers = {
    "Content-Type": "application/json",
    ...(options.headers || {})
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    credentials: "include",
    headers
  });

  const data = await response.json().catch(() => ({}));
  if (data.token) sessionStorage.setItem(SESSION_TOKEN_KEY, data.token);
  if (path === "/api/auth/logout") sessionStorage.removeItem(SESSION_TOKEN_KEY);
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}

function money(value) {
  return Number(value || 0).toLocaleString("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2
  });
}

function Status({ value }) {
  const color = value === "successful" ? "success" :
    value === "failed" ? "error" : "warning";
  return <Chip size="small" color={color} label={value || "pending"} />;
}

function loadRazorpayScript() {
  return new Promise((resolve) => {
    if (window.Razorpay) return resolve(true);
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export default function Portal() {
  const [role, setRole] = useState("");
  const [customer, setCustomer] = useState(null);
  const [mode, setMode] = useState("login");
  const [adminMode, setAdminMode] = useState(false);
  const [form, setForm] = useState({
    name: "", mobile: "", email: "", password: "", username: ""
  });
  const [category, setCategory] = useState("GOLD");
  const [amount, setAmount] = useState("500");
  const [transactions, setTransactions] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [summary, setSummary] = useState(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const updateForm = (key) => (event) =>
    setForm((old) => ({ ...old, [key]: event.target.value }));

  async function loadCustomerData() {
    const data = await api("/api/customer/transactions");
    setTransactions(data.transactions || []);
  }

  async function loadAdminData() {
    const [s, c, t] = await Promise.all([
      api("/api/admin/summary"),
      api("/api/admin/customers"),
      api("/api/admin/transactions")
    ]);
    setSummary(s);
    setCustomers(c.customers || []);
    setTransactions(t.transactions || []);
  }

  async function refreshSession() {
    try {
      const data = await api("/api/auth/me");
      if (!data.authenticated) {
        sessionStorage.removeItem(SESSION_TOKEN_KEY);
        return;
      }
      setRole(data.role);
      setCustomer(data.customer || null);
      if (data.role === "customer") await loadCustomerData();
      if (data.role === "admin") await loadAdminData();
    } catch {
      setRole("");
    }
  }

  useEffect(() => {
    refreshSession();
  }, []);

  useEffect(() => {
    if (!role) return undefined;
    const timer = window.setInterval(() => {
      const refresh = role === "admin" ? loadAdminData : loadCustomerData;
      refresh().catch((err) => setError(err.message));
    }, 30000);
    return () => window.clearInterval(timer);
  }, [role]);

  async function submitAuth(event) {
    event.preventDefault();
    setError("");
    setMessage("");
    setBusy(true);

    try {
      if (adminMode) {
        await api("/api/admin/login", {
          method: "POST",
          body: JSON.stringify({
            username: form.username,
            password: form.password
          })
        });
        setRole("admin");
        setCustomer(null);
        await loadAdminData();
        setMessage("Administrator login successful.");
      } else if (mode === "register") {
        const data = await api("/api/auth/register", {
          method: "POST",
          body: JSON.stringify({
            name: form.name,
            mobile: form.mobile,
            email: form.email,
            password: form.password
          })
        });
        setRole("customer");
        setCustomer(data.customer);
        await loadCustomerData();
        setMessage("Your account has been created.");
      } else {
        const data = await api("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({
            mobile: form.mobile,
            password: form.password
          })
        });
        setRole("customer");
        setCustomer(data.customer);
        await loadCustomerData();
        setMessage("Login successful.");
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    try {
      await api("/api/auth/logout", { method: "POST", body: "{}" });
    } finally {
      sessionStorage.removeItem(SESSION_TOKEN_KEY);
      setRole("");
      setCustomer(null);
      setTransactions([]);
      setCustomers([]);
      setSummary(null);
      setMessage("You have been logged out.");
      setError("");
    }
  }

  async function startPayment() {
    setError("");
    setMessage("");

    const value = Number(amount);
    if (!Number.isInteger(value) || value < 500 || value > 100000) {
      setError("Enter an amount between ₹500 and ₹1,00,000.");
      return;
    }

    setBusy(true);
    try {
      const order = await api("/api/payments/create-order", {
        method: "POST",
        body: JSON.stringify({ category, amount: value })
      });

      const loaded = await loadRazorpayScript();
      if (!loaded) throw new Error("Unable to load Razorpay Checkout.");

      const checkout = new window.Razorpay({
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        name: "SG Smart Gold Investing",
        description: category,
        order_id: order.orderId,
        prefill: {
          name: customer?.name || "",
          contact: customer?.mobile || "",
          email: customer?.email || ""
        },
        theme: { color: "#9B6500" },
        handler: async (response) => {
          try {
            const result = await api("/api/payments/verify", {
              method: "POST",
              body: JSON.stringify({
                orderId: response.razorpay_order_id,
                paymentId: response.razorpay_payment_id,
                signature: response.razorpay_signature
              })
            });
            setMessage(result.message || "Payment verification completed.");
            await loadCustomerData();
          } catch (err) {
            setError(err.message);
            await loadCustomerData();
          }
        },
        modal: {
          ondismiss: () => loadCustomerData().catch(() => {})
        }
      });

      checkout.on("payment.failed", () => {
        setError("Payment failed. Check your transaction history for the latest status.");
        loadCustomerData().catch(() => {});
      });
      checkout.open();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const successfulTotal = transactions
    .filter((t) => t.status === "successful")
    .reduce((sum, t) => sum + Number(t.amount || 0), 0);

  const successfulCount = transactions
    .filter((t) => t.status === "successful").length;

  const heading = {
    color: "#805400",
    fontWeight: 800,
    mb: 2
  };

  return (
    <Box id="customer-portal" sx={{ bgcolor: "#FFF9E9", py: 5 }}>
      <Container maxWidth="lg">
        <Box sx={{
          display: "flex",
          justifyContent: "center",
          mb: 2,
          p: 2,
          bgcolor: "#003B20",
          borderRadius: 3,
          border: "2px solid #D9A928"
        }}>
          <BrandLogo size="normal" />
        </Box>
        <Typography variant="h4" textAlign="center" sx={heading}>
          SG Smart Gold Investing
        </Typography>
        <Typography textAlign="center" color="text.secondary" mb={4}>
          Customer account · Gold · Silver · 1GM Gold Saving
        </Typography>

        {message && <Alert severity="success" sx={{ mb: 2 }}>{message}</Alert>}
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

        {!role && (
          <Paper elevation={3} sx={{ maxWidth: 520, mx: "auto", p: { xs: 2, sm: 4 }, borderRadius: 3 }}>
            <Box sx={{
              bgcolor: "#003B20",
              border: "2px solid #D9A928",
              borderRadius: 2,
              p: 2,
              mb: 3
            }}>
              <BrandLogo size="large" />
            </Box>
            <Stack direction="row" spacing={1} justifyContent="center" mb={3}>
              <Button variant={!adminMode ? "contained" : "outlined"}
                onClick={() => { setAdminMode(false); setError(""); }}>
                Customer
              </Button>
              <Button variant={adminMode ? "contained" : "outlined"}
                onClick={() => { setAdminMode(true); setError(""); }}>
                Admin
              </Button>
            </Stack>

            {!adminMode && (
              <Stack direction="row" spacing={1} justifyContent="center" mb={3}>
                <Button variant={mode === "login" ? "contained" : "text"}
                  onClick={() => setMode("login")}>Login</Button>
                <Button variant={mode === "register" ? "contained" : "text"}
                  onClick={() => setMode("register")}>Register</Button>
              </Stack>
            )}

            <Box component="form" onSubmit={submitAuth}>
              <Typography variant="h6" fontWeight={700} mb={2}>
                {adminMode ? "Administrator Login" :
                  mode === "register" ? "Create Customer Account" : "Customer Login"}
              </Typography>

              {adminMode ? (
                <TextField fullWidth label="Admin username" margin="normal"
                  value={form.username} onChange={updateForm("username")} required />
              ) : mode === "register" ? (
                <>
                  <TextField fullWidth label="Full name" margin="normal"
                    value={form.name} onChange={updateForm("name")} required />
                  <TextField fullWidth label="Mobile number" margin="normal"
                    value={form.mobile} onChange={updateForm("mobile")} required />
                  <TextField fullWidth label="Email (optional)" type="email" margin="normal"
                    value={form.email} onChange={updateForm("email")} />
                </>
              ) : (
                <TextField fullWidth label="Mobile number" margin="normal"
                  value={form.mobile} onChange={updateForm("mobile")} required />
              )}

              <TextField fullWidth label="Password" type="password" margin="normal"
                value={form.password} onChange={updateForm("password")}
                inputProps={{ minLength: mode === "register" && !adminMode ? 8 : undefined }}
                required />

              <Button fullWidth type="submit" variant="contained"
                disabled={busy} sx={{ mt: 3, py: 1.3, bgcolor: "#9B6500" }}>
                {busy ? "Please wait..." :
                  adminMode ? "Admin Login" :
                    mode === "register" ? "Create Account" : "Login"}
              </Button>
              {!adminMode && mode === "register" && (
                <Typography variant="caption" display="block" mt={2} color="text.secondary">
                  Password must contain at least 8 characters. SMS OTP is not required.
                </Typography>
              )}
            </Box>
          </Paper>
        )}

        {role === "customer" && (
          <Stack spacing={3}>
            <Box sx={{
              bgcolor: "#003B20",
              border: "2px solid #D9A928",
              borderRadius: 3,
              p: 2,
              display: "flex",
              justifyContent: "center"
            }}>
              <BrandLogo size="compact" />
            </Box>
            <Paper sx={{ p: 2, borderRadius: 3 }}>
              <Stack direction={{ xs: "column", sm: "row" }}
                justifyContent="space-between" alignItems={{ sm: "center" }} spacing={2}>
                <Box>
                  <Typography variant="h6" fontWeight={700}>
                    Welcome, {customer?.name}
                  </Typography>
                  <Typography color="text.secondary">
                    Mobile: {customer?.mobile}
                  </Typography>
                </Box>
                <Button variant="outlined" onClick={logout}>Logout</Button>
              </Stack>
            </Paper>

            <Grid container spacing={2}>
              <Grid size={{ xs: 12, sm: 6 }}>
                <Card><CardContent>
                  <Typography color="text.secondary">Successful payments</Typography>
                  <Typography variant="h4" fontWeight={800} color="success.main">
                    {money(successfulTotal)}
                  </Typography>
                </CardContent></Card>
              </Grid>
              <Grid size={{ xs: 12, sm: 6 }}>
                <Card><CardContent>
                  <Typography color="text.secondary">Successful transactions</Typography>
                  <Typography variant="h4" fontWeight={800}>
                    {successfulCount}
                  </Typography>
                </CardContent></Card>
              </Grid>
            </Grid>

            <Paper sx={{ p: { xs: 2, sm: 3 }, borderRadius: 3 }}>
              <Typography variant="h6" fontWeight={800} mb={2}>
                Make a Payment
              </Typography>
              <Grid container spacing={2} alignItems="center">
                <Grid size={{ xs: 12, sm: 5 }}>
                  <TextField select fullWidth label="Choose category"
                    value={category} onChange={(e) => setCategory(e.target.value)}>
                    {categories.map((item) =>
                      <MenuItem key={item} value={item}>{item}</MenuItem>
                    )}
                  </TextField>
                </Grid>
                <Grid size={{ xs: 12, sm: 4 }}>
                  <TextField fullWidth type="number" label="Amount (INR)"
                    value={amount} onChange={(e) => setAmount(e.target.value)}
                    inputProps={{ min: 500, max: 100000, step: 1 }} />
                </Grid>
                <Grid size={{ xs: 12, sm: 3 }}>
                  <Button fullWidth variant="contained" disabled={busy}
                    onClick={startPayment} sx={{ py: 1.8, bgcolor: "#9B6500" }}>
                    {busy ? "Please wait..." : "Pay Now"}
                  </Button>
                </Grid>
              </Grid>
              <Typography variant="caption" color="text.secondary" display="block" mt={2}>
                Minimum ₹500 · Maximum ₹1,00,000. Payment status is confirmed by the server.
              </Typography>
            </Paper>

            <Paper sx={{ p: { xs: 1, sm: 3 }, borderRadius: 3 }}>
              <Stack direction="row" justifyContent="space-between" alignItems="center" p={1}>
                <Typography variant="h6" fontWeight={800}>My Transactions</Typography>
                <Button onClick={() => loadCustomerData().catch((e) => setError(e.message))}>
                  Refresh
                </Button>
              </Stack>
              <Divider />
              {transactions.length === 0 ? (
                <Typography p={3} color="text.secondary">No transactions yet.</Typography>
              ) : (
                <Box sx={{ overflowX: "auto" }}>
                  <Table size="small">
                    <TableHead><TableRow>
                      <TableCell>Date</TableCell><TableCell>Category</TableCell>
                      <TableCell>Amount</TableCell><TableCell>Status</TableCell>
                      <TableCell>Order ID</TableCell><TableCell>Payment ID</TableCell>
                    </TableRow></TableHead>
                    <TableBody>
                      {transactions.map((t) => (
                        <TableRow key={t.id}>
                          <TableCell>{new Date(t.createdAt + (t.createdAt?.endsWith("Z") ? "" : "Z")).toLocaleString("en-IN")}</TableCell>
                          <TableCell>{t.category}</TableCell>
                          <TableCell>{money(t.amount)}</TableCell>
                          <TableCell><Status value={t.status} /></TableCell>
                          <TableCell>{t.orderId || "—"}</TableCell>
                          <TableCell>{t.paymentId || "—"}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Box>
              )}
            </Paper>
          </Stack>
        )}

        {role === "admin" && (
          <Stack spacing={3}>
            <Box sx={{
              bgcolor: "#003B20",
              border: "2px solid #D9A928",
              borderRadius: 3,
              p: 2,
              display: "flex",
              justifyContent: "center"
            }}>
              <BrandLogo size="compact" />
            </Box>
            <Paper sx={{ p: 2, borderRadius: 3 }}>
              <Stack direction="row" justifyContent="space-between" alignItems="center">
                <Box>
                  <Typography variant="h6" fontWeight={800}>Administrator Dashboard</Typography>
                  <Typography color="text.secondary">All customers and payment records</Typography>
                </Box>
                <Button variant="outlined" onClick={logout}>Logout</Button>
              </Stack>
            </Paper>

            {summary && (
              <Grid container spacing={2}>
                {[
                  ["Customers", summary.customers],
                  ["Transactions", summary.totalTransactions],
                  ["Successful amount", money(summary.successfulAmount)],
                  ["Successful", summary.successfulCount],
                  ["Pending", summary.pendingCount],
                  ["Failed", summary.failedCount]
                ].map(([label, value]) => (
                  <Grid size={{ xs: 6, sm: 4, md: 2 }} key={label}>
                    <Card sx={{ height: "100%" }}><CardContent>
                      <Typography variant="body2" color="text.secondary">{label}</Typography>
                      <Typography variant="h6" fontWeight={800}>{value ?? 0}</Typography>
                    </CardContent></Card>
                  </Grid>
                ))}
              </Grid>
            )}

            <Paper sx={{ p: { xs: 1, sm: 3 }, borderRadius: 3 }}>
              <Stack direction="row" justifyContent="space-between" p={1}>
                <Typography variant="h6" fontWeight={800}>All Transactions</Typography>
                <Button onClick={() => loadAdminData().catch((e) => setError(e.message))}>Refresh</Button>
              </Stack>
              <Box sx={{ overflowX: "auto" }}>
                <Table size="small">
                  <TableHead><TableRow>
                    <TableCell>Customer</TableCell><TableCell>Mobile</TableCell>
                    <TableCell>Category</TableCell><TableCell>Amount</TableCell>
                    <TableCell>Status</TableCell><TableCell>Date</TableCell>
                    <TableCell>Order ID</TableCell><TableCell>Payment ID</TableCell>
                  </TableRow></TableHead>
                  <TableBody>
                    {transactions.map((t) => (
                      <TableRow key={t.id}>
                        <TableCell>{t.customerName}</TableCell>
                        <TableCell>{t.customerMobile}</TableCell>
                        <TableCell>{t.category}</TableCell>
                        <TableCell>{money(t.amount)}</TableCell>
                        <TableCell><Status value={t.status} /></TableCell>
                        <TableCell>{new Date(t.createdAt + (t.createdAt?.endsWith("Z") ? "" : "Z")).toLocaleString("en-IN")}</TableCell>
                        <TableCell>{t.orderId || "—"}</TableCell>
                        <TableCell>{t.paymentId || "—"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                {transactions.length === 0 &&
                  <Typography p={3} color="text.secondary">No transactions recorded.</Typography>}
              </Box>
            </Paper>

            <Paper sx={{ p: { xs: 1, sm: 3 }, borderRadius: 3 }}>
              <Typography variant="h6" fontWeight={800} p={1}>Registered Customers</Typography>
              <Box sx={{ overflowX: "auto" }}>
                <Table size="small">
                  <TableHead><TableRow>
                    <TableCell>Name</TableCell><TableCell>Mobile</TableCell>
                    <TableCell>Email</TableCell><TableCell>Registered</TableCell>
                  </TableRow></TableHead>
                  <TableBody>
                    {customers.map((c) => (
                      <TableRow key={c.id}>
                        <TableCell>{c.name}</TableCell><TableCell>{c.mobile}</TableCell>
                        <TableCell>{c.email || "—"}</TableCell>
                        <TableCell>{c.createdAt}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Box>
            </Paper>
          </Stack>
        )}
      </Container>
    </Box>
  );
}
