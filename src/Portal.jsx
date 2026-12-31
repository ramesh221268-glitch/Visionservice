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
  const color = value === "successful" || value === "paid" ? "success" :
    value === "failed" ? "error" : "warning";
  return <Chip size="small" color={color} label={value || "pending"} />;
}

// Account security: password updates, forced reset flow, and admin-only record controls.
export default function Portal() {
  const [role, setRole] = useState("");
  const [customer, setCustomer] = useState(null);
  const [mode, setMode] = useState("login");
  const [adminMode, setAdminMode] = useState(false);
  const [form, setForm] = useState({
    name: "", mobile: "", email: "", password: "", username: ""
  });
  const [paymentForm, setPaymentForm] = useState({
    customerId: "", category: "GOLD", amount: "", paidAmount: "0", notes: ""
  });
  const [editingTransactionId, setEditingTransactionId] = useState(null);
  const [transactions, setTransactions] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [summary, setSummary] = useState(null);
  const [auditLogs, setAuditLogs] = useState([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [passwordForm, setPasswordForm] = useState({ currentPassword: "", newPassword: "", confirmPassword: "" });
  const [resetPasswordResult, setResetPasswordResult] = useState(null);

  const updateForm = (key) => (event) =>
    setForm((old) => ({ ...old, [key]: event.target.value }));

  async function loadCustomerData() {
    const data = await api("/api/customer/transactions");
    setTransactions(data.transactions || []);
  }

  async function loadAdminData() {
    const [s, c, t, a] = await Promise.all([
      api("/api/admin/summary"),
      api("/api/admin/customers"),
      api("/api/admin/transactions"),
      api("/api/admin/audit-logs?limit=100")
    ]);
    setSummary(s);
    setCustomers(c.customers || []);
    setTransactions(t.transactions || []);
    setAuditLogs(a.logs || []);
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
      const needsPasswordChange = Boolean(data.mustChangePassword || data.customer?.mustChangePassword);
      setMustChangePassword(needsPasswordChange);
      if (data.role === "customer" && !needsPasswordChange) await loadCustomerData();
      if (data.role === "admin") await loadAdminData();
    } catch {
      setRole("");
    }
  }

  useEffect(() => {
    refreshSession();
  }, []);

  useEffect(() => {
    if (!role || (role === "customer" && mustChangePassword)) return undefined;
    const timer = window.setInterval(() => {
      const refresh = role === "admin" ? loadAdminData : loadCustomerData;
      refresh().catch((err) => setError(err.message));
    }, 30000);
    return () => window.clearInterval(timer);
  }, [role, mustChangePassword]);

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
        setMustChangePassword(false);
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
        setMustChangePassword(false);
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
        const needsPasswordChange = Boolean(data.customer?.mustChangePassword);
        setMustChangePassword(needsPasswordChange);
        if (!needsPasswordChange) await loadCustomerData();
        setMessage(needsPasswordChange ? "Admin reset your password. Change the temporary password to continue." : "Login successful.");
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
      setMustChangePassword(false);
      setCustomer(null);
      setTransactions([]);
      setCustomers([]);
      setSummary(null);
      setMessage("You have been logged out.");
      setError("");
    }
  }

  function beginEditPayment(transaction) {
    setEditingTransactionId(transaction.id);
    setPaymentForm({
      customerId: String(transaction.customerId),
      category: transaction.category,
      amount: String(transaction.amount),
      paidAmount: String(transaction.paidAmount ?? 0),
      notes: transaction.notes || ""
    });
    setMessage("");
    setError("");
  }

  function resetPaymentForm() {
    setEditingTransactionId(null);
    setPaymentForm({ customerId: "", category: "GOLD", amount: "", paidAmount: "0", notes: "" });
  }

  async function savePaymentRecord(event) {
    event.preventDefault();
    setError("");
    setMessage("");

    const payload = {
      ...(editingTransactionId ? {} : { customerId: Number(paymentForm.customerId) }),
      category: paymentForm.category,
      amount: Number(paymentForm.amount),
      paidAmount: Number(paymentForm.paidAmount),
      notes: paymentForm.notes.trim()
    };

    if ((!editingTransactionId && !payload.customerId) ||
        !Number.isInteger(payload.amount) || payload.amount < 1 || payload.amount > 10000000 ||
        !Number.isInteger(payload.paidAmount) || payload.paidAmount < 0 ||
        payload.paidAmount > payload.amount) {
      setError("Enter a valid customer, total amount and collected amount. Collected amount cannot exceed the total.");
      return;
    }

    setBusy(true);
    try {
      const path = editingTransactionId
        ? `/api/admin/transactions/${editingTransactionId}`
        : "/api/admin/transactions";
      await api(path, {
        method: editingTransactionId ? "PATCH" : "POST",
        body: JSON.stringify(payload)
      });
      setMessage(editingTransactionId ? "Payment record updated." : "Payment record created.");
      resetPaymentForm();
      await loadAdminData();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }


  async function changePassword(event, isAdmin = false) {
    event.preventDefault();
    setError("");
    setMessage("");
    if (passwordForm.newPassword.length < 8 || passwordForm.newPassword !== passwordForm.confirmPassword) {
      setError("New password must be at least 8 characters and both entries must match.");
      return;
    }
    setBusy(true);
    try {
      const data = await api(isAdmin ? "/api/admin/change-password" : "/api/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ currentPassword: passwordForm.currentPassword, newPassword: passwordForm.newPassword })
      });
      setPasswordForm({ currentPassword: "", newPassword: "", confirmPassword: "" });
      setMustChangePassword(false);
      setMessage(data.message || "Password changed successfully.");
      if (!isAdmin) await loadCustomerData();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function resetCustomerPassword(item) {
    if (!window.confirm(`Generate a temporary password for ${item.name}? Their current password will stop working.`)) return;
    setError("");
    setMessage("");
    try {
      const data = await api(`/api/admin/customers/${item.id}/reset-password`, { method: "POST", body: "{}" });
      setResetPasswordResult({ name: item.name, password: data.temporaryPassword });
      setMessage("Temporary password generated. Copy it and share it securely; it is shown only once.");
    } catch (err) {
      setError(err.message);
    }
  }

  async function setCustomerActive(item, active) {
    if (!window.confirm(`${active ? "Reactivate" : "Deactivate"} ${item.name}'s account?`)) return;
    try {
      await api(`/api/admin/customers/${item.id}/status`, { method: "PATCH", body: JSON.stringify({ active }) });
      setMessage(active ? "Customer reactivated." : "Customer deactivated.");
      await loadAdminData();
    } catch (err) {
      setError(err.message);
    }
  }

  async function permanentlyDeleteCustomer(item) {
    if (item.isActive) {
      setError("Deactivate this customer first. Permanent deletion is available only for deactivated accounts.");
      return;
    }
    const confirmText = window.prompt(`Permanent deletion removes ${item.name} and ALL linked payment history. Type DELETE CUSTOMER ${item.id} to continue.`);
    if (confirmText !== `DELETE CUSTOMER ${item.id}`) return;
    try {
      await api(`/api/admin/customers/${item.id}`, { method: "DELETE", body: JSON.stringify({ confirmText }) });
      setMessage("Customer and associated payment history permanently deleted.");
      await loadAdminData();
    } catch (err) {
      setError(err.message);
    }
  }

  async function deletePaymentRecord(transaction) {
    if (!window.confirm(`Delete payment record #${transaction.id}? This cannot be undone.`)) return;
    try {
      await api(`/api/admin/transactions/${transaction.id}`, { method: "DELETE", body: "{}" });
      setMessage("Payment record deleted.");
      await loadAdminData();
    } catch (err) {
      setError(err.message);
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
    <Box id="customer-portal" sx={{ minHeight: "100vh", background: "linear-gradient(180deg, #f5f7f2 0%, #fffaf0 48%, #f7f8f5 100%)", py: { xs: 2.5, sm: 4, md: 6 } }}>
      <Container maxWidth="lg">
        <Box sx={{
          display: "flex",
          justifyContent: "center",
          mb: 2,
          p: 2,
          bgcolor: "#003B20",
          borderRadius: 4,
          border: "1px solid rgba(217,169,40,0.8)",
          boxShadow: "0 14px 35px rgba(0,59,32,0.16)",
          background: "linear-gradient(135deg, #003B20 0%, #075532 100%)"
        }}>
          <BrandLogo size="normal" />
        </Box>
        <Typography variant="h4" textAlign="center" sx={{ ...heading, fontSize: { xs: "1.65rem", sm: "2rem" }, letterSpacing: "-0.03em", mb: 1 }}>
          SG Smart Gold Investing
        </Typography>
        <Typography textAlign="center" color="text.secondary" mb={4}>
          Customer account · Gold · Silver · 1GM Gold Saving
        </Typography>

        {message && <Alert severity="success" sx={{ mb: 2 }}>{message}</Alert>}
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

        {!role && (
          <Paper elevation={0} sx={{ maxWidth: 520, mx: "auto", p: { xs: 2.25, sm: 4 }, borderRadius: 4, border: "1px solid #e5e9e2", boxShadow: "0 20px 55px rgba(20,45,30,0.10)", background: "rgba(255,255,255,0.96)" }}>
            <Box sx={{
              bgcolor: "#003B20",
              border: "2px solid #D9A928",
              borderRadius: 3,
              p: 2,
              mb: 3,
              boxShadow: "inset 0 1px 0 rgba(255,255,255,0.12)"
            }}>
              <BrandLogo size="large" />
            </Box>
            {!adminMode && (
              <Box sx={{
                display: "grid",
                gridTemplateColumns: { xs: "1fr", sm: "112px minmax(0, 1fr)" },
                alignItems: "center",
                gap: 2,
                p: 2,
                mb: 3,
                borderRadius: 3,
                border: "1px solid #e8dfc9",
                background: "linear-gradient(135deg, #fffaf0 0%, #f5f8f3 100%)"
              }}>
                <Box sx={{ display: "flex", justifyContent: "center" }}>
                  <svg viewBox="0 0 140 150" role="img" aria-label="Friendly security guardian wearing gold and silver chains" style={{ width: "112px", maxWidth: "100%", height: "auto" }}>
                    <path d="M70 8 126 29v42c0 35-23 58-56 72C37 129 14 106 14 71V29Z" fill="#e7f0e8" stroke="#0b5735" strokeWidth="5"/>
                    <path d="M70 19 115 36v35c0 27-17 47-45 60-28-13-45-33-45-60V36Z" fill="#fffdf7"/>
                    <path d="M47 58c0-17 10-28 23-28s23 11 23 28v12H47Z" fill="#f2c99e" stroke="#704b35" strokeWidth="2.5"/>
                    <path d="M48 53c2-17 12-26 23-26 12 0 21 9 23 25-9-4-17-10-22-17-5 9-14 15-24 18Z" fill="#263c32"/>
                    <circle cx="61" cy="59" r="2.5" fill="#263c32"/><circle cx="82" cy="59" r="2.5" fill="#263c32"/>
                    <path d="M63 69q7 6 14 0" fill="none" stroke="#8b4e38" strokeWidth="2.5" strokeLinecap="round"/>
                    <path d="M42 91q28-18 56 0l9 29H33Z" fill="#0b5735" stroke="#17432e" strokeWidth="2"/>
                    <path d="M46 88q24 27 48 0" fill="none" stroke="#d9a928" strokeWidth="5" strokeLinecap="round"/>
                    <path d="M50 91q20 21 40 0" fill="none" stroke="#b9c3cc" strokeWidth="4" strokeLinecap="round"/>
                    <path d="m70 104-8 9 8 10 8-10Z" fill="#d9a928" stroke="#9b6500" strokeWidth="2"/>
                    <path d="M36 96 23 109m81-13 13 13" stroke="#f2c99e" strokeWidth="9" strokeLinecap="round"/>
                    <circle cx="113" cy="108" r="12" fill="#fff" stroke="#0b5735" strokeWidth="3"/>
                    <path d="m107 108 4 4 8-9" fill="none" stroke="#0b7a45" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </Box>
                <Box>
                  <Typography sx={{ color: "#16442e", fontWeight: 800, fontSize: "1rem", mb: 0.5 }}>
                    Your trust matters
                  </Typography>
                  <Stack spacing={0.7}>
                    {[
                      ["🔒", "Private account", "Your details are visible only to authorized users."],
                      ["👤", "Personal access", "You can view your own account and payment records."],
                      ["🛡️", "Password protection", "Passwords are securely stored, not shown to staff."],
                      ["💾", "Data care", "We take steps to protect account records."]
                    ].map(([icon, title, detail]) => (
                      <Box key={title} sx={{ display: "flex", gap: 1, alignItems: "flex-start" }}>
                        <Typography component="span" sx={{ fontSize: "0.95rem", lineHeight: 1.35 }}>{icon}</Typography>
                        <Box>
                          <Typography sx={{ color: "#294735", fontSize: "0.78rem", fontWeight: 800, lineHeight: 1.25 }}>{title}</Typography>
                          <Typography sx={{ color: "#66736a", fontSize: "0.72rem", lineHeight: 1.35 }}>{detail}</Typography>
                        </Box>
                      </Box>
                    ))}
                  </Stack>
                </Box>
              </Box>
            )}
            <Stack direction="row" spacing={1} justifyContent="center" mb={3} sx={{ p: 0.6, bgcolor: "#f1f4ef", borderRadius: 3 }}>
              <Button fullWidth variant={!adminMode ? "contained" : "text"}
                onClick={() => { setAdminMode(false); setError(""); }}
                sx={{ py: 1.15, borderRadius: 2.5, fontWeight: 800, boxShadow: !adminMode ? "0 4px 12px rgba(0,59,32,0.18)" : "none" }}>
                Customer
              </Button>
              <Button fullWidth variant={adminMode ? "contained" : "text"}
                onClick={() => { setAdminMode(true); setError(""); }}
                sx={{ py: 1.15, borderRadius: 2.5, fontWeight: 800, boxShadow: adminMode ? "0 4px 12px rgba(0,59,32,0.18)" : "none" }}>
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
              <Typography variant="h5" fontWeight={800} mb={0.75} sx={{ color: "#163b29", letterSpacing: "-0.02em" }}>
                {adminMode ? "Administrator Login" :
                  mode === "register" ? "Create Customer Account" : "Welcome back"}
              </Typography>
              <Typography variant="body2" color="text.secondary" mb={2}>
                {adminMode ? "Sign in to manage customers and account records." :
                  mode === "register" ? "Create your secure customer account." : "Sign in to view your account and payment information."}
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
                disabled={busy} sx={{ mt: 3, py: 1.5, bgcolor: "#9B6500", borderRadius: 2.5, fontWeight: 800, fontSize: "1rem", boxShadow: "0 7px 16px rgba(155,101,0,0.2)", "&:hover": { bgcolor: "#805400", boxShadow: "0 9px 20px rgba(155,101,0,0.25)" } }}>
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

            <Paper component="form" onSubmit={(e) => changePassword(e, false)} sx={{ p: 2, borderRadius: 3 }}>
              <Typography variant="h6" fontWeight={800} mb={2}>{mustChangePassword ? "Change Temporary Password" : "Change My Password"}</Typography>
              {mustChangePassword && <Alert severity="warning" sx={{ mb: 2 }}>You must set a new password before viewing your account.</Alert>}
              <Stack spacing={2}>
                <TextField fullWidth type="password" label="Current password" value={passwordForm.currentPassword} onChange={(e) => setPasswordForm((v) => ({ ...v, currentPassword: e.target.value }))} required />
                <TextField fullWidth type="password" label="New password (minimum 8 characters)" value={passwordForm.newPassword} onChange={(e) => setPasswordForm((v) => ({ ...v, newPassword: e.target.value }))} inputProps={{ minLength: 8 }} required />
                <TextField fullWidth type="password" label="Confirm new password" value={passwordForm.confirmPassword} onChange={(e) => setPasswordForm((v) => ({ ...v, confirmPassword: e.target.value }))} inputProps={{ minLength: 8 }} required />
                <Button type="submit" variant="contained" disabled={busy} sx={{ alignSelf: "flex-start", bgcolor: "#9B6500" }}>{busy ? "Updating..." : "Update Password"}</Button>
              </Stack>
            </Paper>
            {!mustChangePassword && <>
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

            <Paper sx={{ p: 2, borderRadius: 3 }}>
              <Typography variant="h6" fontWeight={800} mb={1}>
                Payment Information
              </Typography>
              <Typography color="text.secondary">
                Payment amounts and collection records are maintained by the administrator.
                This account is view-only. Please contact the administrator for updates.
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
                      <TableCell>Total Amount</TableCell><TableCell>Collected</TableCell>
                      <TableCell>Balance</TableCell><TableCell>Status</TableCell>
                    </TableRow></TableHead>
                    <TableBody>
                      {transactions.map((t) => (
                        <TableRow key={t.id}>
                          <TableCell>{new Date(t.createdAt + (t.createdAt?.endsWith("Z") ? "" : "Z")).toLocaleString("en-IN")}</TableCell>
                          <TableCell>{t.category}</TableCell>
                          <TableCell>{money(t.amount)}</TableCell>
                          <TableCell>{money(t.paidAmount)}</TableCell>
                          <TableCell>{money(Math.max(0, Number(t.amount || 0) - Number(t.paidAmount || 0)))}</TableCell>
                          <TableCell><Status value={Number(t.paidAmount || 0) > 0 && Number(t.paidAmount || 0) < Number(t.amount || 0) ? "partially paid" : t.status === "successful" ? "paid" : t.status} /></TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Box>
              )}
            </Paper>
            </>}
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

            <Paper component="form" onSubmit={(e) => changePassword(e, true)} sx={{ p: 2, borderRadius: 3 }}>
              <Typography variant="h6" fontWeight={800} mb={2}>Change Administrator Password</Typography>
              <Grid container spacing={2}>
                <Grid size={{ xs: 12, sm: 4 }}><TextField fullWidth type="password" label="Current password" value={passwordForm.currentPassword} onChange={(e) => setPasswordForm((v) => ({ ...v, currentPassword: e.target.value }))} required /></Grid>
                <Grid size={{ xs: 12, sm: 4 }}><TextField fullWidth type="password" label="New password (minimum 8 characters)" value={passwordForm.newPassword} onChange={(e) => setPasswordForm((v) => ({ ...v, newPassword: e.target.value }))} inputProps={{ minLength: 8 }} required /></Grid>
                <Grid size={{ xs: 12, sm: 4 }}><TextField fullWidth type="password" label="Confirm new password" value={passwordForm.confirmPassword} onChange={(e) => setPasswordForm((v) => ({ ...v, confirmPassword: e.target.value }))} inputProps={{ minLength: 8 }} required /></Grid>
                <Grid size={{ xs: 12 }}><Button type="submit" variant="contained" disabled={busy} sx={{ bgcolor: "#9B6500" }}>Update Admin Password</Button></Grid>
              </Grid>
            </Paper>
            {resetPasswordResult && (
              <Alert severity="warning" action={<Button color="inherit" size="small" onClick={() => { navigator.clipboard?.writeText(resetPasswordResult.password); }}>Copy</Button>}>
                Temporary password for {resetPasswordResult.name}: <strong>{resetPasswordResult.password}</strong> — share securely; it is displayed only once.
              </Alert>
            )}
            {summary && (
              <Grid container spacing={2}>
                {[
                  ["Customers", summary.customers],
                  ["Transactions", summary.totalTransactions],
                  ["Amount collected", money(summary.successfulAmount)],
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

            <Paper sx={{ p: { xs: 2, sm: 3 }, borderRadius: 3 }}>
              <Stack direction="row" justifyContent="space-between" alignItems="center" mb={1}>
                <Box>
                  <Typography variant="h6" fontWeight={800}>Admin Access Log</Typography>
                  <Typography variant="body2" color="text.secondary">Recent administrator sign-ins and protected actions. Passwords and customer details are never recorded here.</Typography>
                </Box>
                <Button onClick={() => loadAdminData().catch((e) => setError(e.message))}>Refresh</Button>
              </Stack>
              <Divider />
              {auditLogs.length === 0 ? (
                <Typography color="text.secondary" p={2}>No administrator activity recorded yet.</Typography>
              ) : (
                <Box sx={{ overflowX: "auto" }}>
                  <Table size="small">
                    <TableHead><TableRow>
                      <TableCell>Time</TableCell><TableCell>Event</TableCell>
                      <TableCell>Route</TableCell><TableCell>Status</TableCell>
                    </TableRow></TableHead>
                    <TableBody>
                      {auditLogs.map((log) => (
                        <TableRow key={log.id}>
                          <TableCell>{new Date(log.createdAt + (log.createdAt?.endsWith("Z") ? "" : "Z")).toLocaleString("en-IN")}</TableCell>
                          <TableCell>{log.event}</TableCell>
                          <TableCell sx={{ maxWidth: 260, overflowWrap: "anywhere" }}>{log.method} {log.route}</TableCell>
                          <TableCell>{log.statusCode}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Box>
              )}
            </Paper>

            <Paper component="form" onSubmit={savePaymentRecord} sx={{ p: { xs: 2, sm: 3 }, borderRadius: 3 }}>
              <Typography variant="h6" fontWeight={800} mb={2}>
                {editingTransactionId ? "Edit Payment Record" : "Add Payment Record"}
              </Typography>
              <Grid container spacing={2}>
                {!editingTransactionId && (
                  <Grid size={{ xs: 12, sm: 6 }}>
                    <TextField select fullWidth required label="Customer"
                      value={paymentForm.customerId}
                      onChange={(e) => setPaymentForm((old) => ({ ...old, customerId: e.target.value }))}>
                      {customers.filter((item) => item.isActive).map((item) => (
                        <MenuItem key={item.id} value={String(item.id)}>
                          {item.name} — {item.mobile}
                        </MenuItem>
                      ))}
                    </TextField>
                  </Grid>
                )}
                <Grid size={{ xs: 12, sm: editingTransactionId ? 12 : 6 }}>
                  <TextField select fullWidth label="Category" value={paymentForm.category}
                    onChange={(e) => setPaymentForm((old) => ({ ...old, category: e.target.value }))}>
                    {categories.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
                  </TextField>
                </Grid>
                <Grid size={{ xs: 12, sm: 6 }}>
                  <TextField fullWidth required type="number" label="Total amount (₹)"
                    value={paymentForm.amount}
                    onChange={(e) => setPaymentForm((old) => ({ ...old, amount: e.target.value }))}
                    inputProps={{ min: 1, max: 10000000, step: 1 }} />
                </Grid>
                <Grid size={{ xs: 12, sm: 6 }}>
                  <TextField fullWidth required type="number" label="Amount collected (₹)"
                    value={paymentForm.paidAmount}
                    onChange={(e) => setPaymentForm((old) => ({ ...old, paidAmount: e.target.value }))}
                    inputProps={{ min: 0, max: 10000000, step: 1 }} />
                </Grid>
                <Grid size={{ xs: 12 }}>
                  <TextField fullWidth multiline minRows={2} label="Admin notes (optional)"
                    value={paymentForm.notes}
                    onChange={(e) => setPaymentForm((old) => ({ ...old, notes: e.target.value }))} />
                </Grid>
                <Grid size={{ xs: 12 }}>
                  <Stack direction="row" spacing={1}>
                    <Button type="submit" variant="contained" disabled={busy || (!editingTransactionId && customers.length === 0)}
                      sx={{ bgcolor: "#9B6500" }}>
                      {busy ? "Saving..." : editingTransactionId ? "Save Changes" : "Create Record"}
                    </Button>
                    {editingTransactionId && <Button type="button" onClick={resetPaymentForm}>Cancel</Button>}
                  </Stack>
                </Grid>
              </Grid>
              <Typography variant="caption" color="text.secondary" display="block" mt={2}>
                Only administrators can create or edit these records. A record is shown as partially paid when some, but not all, of the amount has been collected.
              </Typography>
            </Paper>

            <Paper sx={{ p: { xs: 1, sm: 3 }, borderRadius: 3 }}>
              <Stack direction="row" justifyContent="space-between" p={1}>
                <Typography variant="h6" fontWeight={800}>All Transactions</Typography>
                <Button onClick={() => loadAdminData().catch((e) => setError(e.message))}>Refresh</Button>
              </Stack>
              <Box sx={{ overflowX: "auto" }}>
                <Table size="small">
                  <TableHead><TableRow>
                    <TableCell>Customer</TableCell><TableCell>Mobile</TableCell>
                    <TableCell>Category</TableCell><TableCell>Total</TableCell>
                    <TableCell>Collected</TableCell><TableCell>Balance</TableCell>
                    <TableCell>Status</TableCell><TableCell>Method / Notes</TableCell>
                    <TableCell>Date</TableCell><TableCell>Action</TableCell>
                  </TableRow></TableHead>
                  <TableBody>
                    {transactions.map((t) => (
                      <TableRow key={t.id}>
                        <TableCell>{t.customerName}</TableCell>
                        <TableCell>{t.customerMobile}</TableCell>
                        <TableCell>{t.category}</TableCell>
                        <TableCell>{money(t.amount)}</TableCell>
                        <TableCell>{money(t.paidAmount)}</TableCell>
                        <TableCell>{money(Math.max(0, Number(t.amount || 0) - Number(t.paidAmount || 0)))}</TableCell>
                        <TableCell><Status value={Number(t.paidAmount || 0) > 0 && Number(t.paidAmount || 0) < Number(t.amount || 0) ? "partially paid" : t.status === "successful" ? "paid" : t.status} /></TableCell>
                        <TableCell>{t.paymentMethod || "manual"}{t.notes ? ` — ${t.notes}` : ""}</TableCell>
                        <TableCell>{new Date(t.createdAt + (t.createdAt?.endsWith("Z") ? "" : "Z")).toLocaleString("en-IN")}</TableCell>
                        <TableCell><Stack direction="row" spacing={0.5}><Button size="small" onClick={() => beginEditPayment(t)}>Edit</Button><Button size="small" color="error" onClick={() => deletePaymentRecord(t)}>Delete</Button></Stack></TableCell>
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
                    <TableCell>Email</TableCell><TableCell>Registered</TableCell><TableCell>Status</TableCell><TableCell>Actions</TableCell>
                  </TableRow></TableHead>
                  <TableBody>
                    {customers.map((c) => (
                      <TableRow key={c.id}>
                        <TableCell>{c.name}</TableCell><TableCell>{c.mobile}</TableCell>
                        <TableCell>{c.email || "—"}</TableCell>
                        <TableCell>{c.createdAt}</TableCell>
                        <TableCell>{c.isActive ? "Active" : "Deactivated"}</TableCell>
                        <TableCell><Stack direction="row" spacing={0.5} flexWrap="wrap"><Button size="small" onClick={() => resetCustomerPassword(c)} disabled={!c.isActive}>Reset password</Button><Button size="small" color={c.isActive ? "warning" : "success"} onClick={() => setCustomerActive(c, !c.isActive)}>{c.isActive ? "Deactivate" : "Reactivate"}</Button><Button size="small" color="error" onClick={() => permanentlyDeleteCustomer(c)}>Delete permanently</Button></Stack></TableCell>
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
