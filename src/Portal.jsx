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
