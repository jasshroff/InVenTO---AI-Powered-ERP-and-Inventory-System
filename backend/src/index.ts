import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import http from 'http';
import path from 'path';
import { Server as SocketIOServer } from 'socket.io';

// 1. Load Env vars
dotenv.config({ path: path.resolve(__dirname, '../.env') });

import connectDB from './config/db';
import { errorHandler } from './middleware/errorHandler';

// Route Imports
import authRoutes from './routes/auth';
import inventoryRoutes from './routes/inventory';
import customerRoutes from './routes/customers';
import billingRoutes from './routes/billing';
import staffRoutes from './routes/staff';
import tagRoutes from './routes/tags';
import dashboardRoutes from './routes/dashboard';
import accountingRoutes from './routes/accounting';
import messagingRoutes from './routes/messaging';
import settingsRoutes from './routes/settings';
import purchaseRoutes from './routes/purchases';
import reportRoutes from './routes/reports';
import schemeRoutes from './routes/schemes';
import orderRoutes from './routes/orders';
import assistantRoutes from './routes/assistant';
import auditRoutes from './routes/audits';
import supportRoutes from './routes/support';
import pluginRoutes from './routes/plugins';
import { startConnector, stopConnector } from './support/connector';
import { setRealtimeServer } from './utils/realtime';
import { captureConsoleErrors } from './support/diagnostics';
import { licenceGate, startLicenceMonitor, stopLicenceMonitor } from './support/licence';

// Keep a redacted copy of recent server errors for diagnostic reports the owner approves
captureConsoleErrors();
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { JWT_SECRET, moduleOn } from './middleware/auth';
import { backfillLegacyInvoices } from './services/ledger';
import Invoice from './models/Invoice';

/** Bills saved before gold/silver bill books existed: record which book each belongs to from its items. */
const backfillBillMetal = async () => {
  const old = await Invoice.find({ bill_metal: { $exists: false } }).select('items.category');
  for (const inv of old) {
    const metals = [...new Set(inv.items.map((i: any) => (i.category === 'silver' ? 'silver' : 'gold')))];
    await Invoice.updateOne({ _id: inv._id }, { $set: { bill_metal: metals.length === 1 ? metals[0] : metals.length ? 'mixed' : 'gold' } });
  }
  if (old.length) console.log(`Recorded gold/silver bill book for ${old.length} earlier invoice(s)`);
};

const app = express();
// Behind nginx (Docker) — use the real client address for login throttling
app.set('trust proxy', 1);
const server = http.createServer(app);

// 2. Parse allowed origins from .env
const envOrigins = process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : [];
const allowedOrigins = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  ...envOrigins
];

/**
 * Requests are allowed from the configured origins, and always from the address the app itself is
 * served on (nginx forwards /api on the same host) — so any counter device on the shop network works.
 */
const originAllowed = (origin: string | undefined, host: string | undefined): boolean => {
  if (!origin || process.env.NODE_ENV === 'development' || allowedOrigins.includes(origin)) return true;
  try { return Boolean(host) && new URL(origin).host === host; } catch { return false; }
};
const hostOf = (headers: http.IncomingHttpHeaders) => String(headers.host || ''); // nginx passes the browser's Host through

// 3. Socket.io setup (every socket must also present a valid sign-in token)
const io = new SocketIOServer(server, {
  cors: { origin: true, methods: ['GET', 'POST'], credentials: true },
  allowRequest: (req, callback) => callback(null, originAllowed(req.headers.origin, hostOf(req.headers))),
});

// 4. Middleware
app.use(cors((req, callback) => {
  const ok = originAllowed(req.headers.origin, hostOf(req.headers));
  callback(ok ? null : new Error('Not allowed by CORS'), {
    origin: ok, credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });
}));

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Date filters (?from, ?to, ?date) must be real dates — reject nonsense with a clear 400 instead of a query crash
app.use('/api', (req, res, next) => {
  for (const key of ['from', 'to', 'date']) {
    const v = req.query[key];
    if (v === undefined || v === '') continue;
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(v) || Number.isNaN(new Date(v).getTime())) {
      res.status(400).json({ error: `Invalid date for "${key}" — use YYYY-MM-DD.` });
      return;
    }
  }
  next();
});
app.set('io', io);
setRealtimeServer(io);

// A store InvyoX has disabled, or whose licence lease has run out, can only sign in and reach Support
app.use('/api', licenceGate);

// 5. Routes
app.use('/api/auth', authRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/staff', staffRoutes);
app.use('/api/tags', moduleOn('tags'), tagRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/accounting', accountingRoutes);
app.use('/api/messaging', moduleOn('messaging'), messagingRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/purchases', moduleOn('purchases'), purchaseRoutes);
app.use('/api/reports', moduleOn('reports'), reportRoutes);
app.use('/api/schemes', moduleOn('schemes'), schemeRoutes);
app.use('/api/orders', moduleOn('orders'), orderRoutes);
app.use('/api/assistant', moduleOn('assistant'), assistantRoutes);
app.use('/api/audits', moduleOn('audit'), auditRoutes);
app.use('/api/support', supportRoutes);
app.use('/api/plugins', pluginRoutes);

// Opening the API address in a browser shows that it is running and where the app is
const apiInfo = (_req: express.Request, res: express.Response) => {
  res.json({
    service: 'InVenTO API',
    status: mongoose.connection.readyState === 1 ? 'running' : 'starting',
    app: 'Open the InVenTO app on port 5173 (e.g. http://localhost:5173) — this port serves the API only.',
    health: '/api/health',
  });
};
app.get('/', apiInfo);
app.get('/api', apiInfo);

app.get('/api/health', (_req, res) => {
  const connected = mongoose.connection.readyState === 1;
  res.status(connected ? 200 : 503).json({
    status: connected ? 'OK' : 'DEGRADED',
    database: connected ? 'Connected' : 'Disconnected',
    timestamp: new Date().toISOString(),
  });
});

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Endpoint not found.' });
});

app.use(errorHandler);

// 6. Socket Logic — only signed-in users receive live store updates
io.use((socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    (socket as any).user = jwt.verify(String(token || ''), JWT_SECRET);
    next();
  } catch {
    next(new Error('unauthorized'));
  }
});

const online = new Map<string, { name: string; role: string; count: number }>();
const broadcastPresence = () => io.emit('presence', [...online.entries()].map(([id, u]) => ({ id, name: u.name, role: u.role })));

io.on('connection', (socket) => {
  const user = (socket as any).user;
  const entry = online.get(user.id) || { name: user.full_name, role: user.role, count: 0 };
  entry.count++;
  online.set(user.id, entry);
  broadcastPresence();
  socket.on('disconnect', () => {
    const e = online.get(user.id);
    if (e && --e.count <= 0) online.delete(user.id);
    broadcastPresence();
  });
});

// 7. Start Procedure
const PORT = parseInt(process.env.PORT || '5000');

const startServer = async () => {
  try {
    await connectDB();
    await backfillLegacyInvoices();
    await backfillBillMetal();
    
    // Use server.listen (NOT app.listen) and bind to 0.0.0.0
    server.listen(PORT, '0.0.0.0', () => {
      console.log(`InVenTO API server listening on port ${PORT}`);
      startConnector();
      startLicenceMonitor();
    });
  } catch (err: any) {
    if (err.code === 'EADDRINUSE') {
      console.error(`💥 Error: Port ${PORT} is already in use. Kill the existing process and try again.`);
    } else {
      console.error('💥 Critical Failure:', err);
    }
    process.exit(1);
  }
};

/**
 * Stop cleanly when Docker (or Ctrl+C) asks: finish open requests, close the database, exit 0.
 * Without this, Node as PID 1 ignores SIGTERM and Docker force-kills it ("Exited (137)").
 */
let shuttingDown = false;
const shutdown = (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received — shutting down InVenTO API`);
  stopConnector();
  stopLicenceMonitor();
  io.close();
  const force = setTimeout(() => process.exit(0), 8000);
  force.unref();
  server.close(async () => {
    await mongoose.disconnect().catch(() => undefined);
    process.exit(0);
  });
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

startServer();

export { app, server, io };