import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import http from 'http';
import { Server as SocketIOServer } from 'socket.io';

import { connectDB } from './config/db';
import { errorHandler } from './middleware/errorHandler';

import authRoutes from './routes/auth';
import inventoryRoutes from './routes/inventory';
import customerRoutes from './routes/customers';
import billingRoutes from './routes/billing';
import staffRoutes from './routes/staff';
import tagRoutes from './routes/tags';
import dashboardRoutes from './routes/dashboard';
import accountingRoutes from './routes/accounting';
import messagingRoutes from './routes/messaging';

import path from 'path';
dotenv.config({ path: path.join(__dirname, '../../.env') });

const app = express();
const server = http.createServer(app);

// Socket.io setup
const io = new SocketIOServer(server, {
  cors: {
    origin: process.env.CORS_ORIGIN || 'http://localhost:5173',
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
  },
});

// Middleware
app.use(cors({ origin: process.env.CORS_ORIGIN || 'http://localhost:5173' }));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Make io accessible to routes
app.set('io', io);

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/staff', staffRoutes);
app.use('/api/tags', tagRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/accounting', accountingRoutes);
app.use('/api/messaging', messagingRoutes);

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'OK', service: 'InVenTO API', database: 'MongoDB', timestamp: new Date().toISOString() });
});

// Error handler
app.use(errorHandler);

// Socket.io connections
io.on('connection', (socket) => {
  console.log(`🔌 Client connected: ${socket.id}`);

  socket.on('join_room', (room: string) => {
    socket.join(room);
    console.log(`${socket.id} joined room: ${room}`);
  });

  socket.on('inventory_update', (data) => {
    io.emit('inventory_changed', data);
  });

  socket.on('new_invoice', (data) => {
    io.emit('invoice_created', data);
  });

  socket.on('stock_alert', (data) => {
    io.emit('stock_alert_notification', data);
  });

  socket.on('accounting_update', (data) => {
    io.emit('accounting_changed', data);
  });

  socket.on('disconnect', () => {
    console.log(`🔌 Client disconnected: ${socket.id}`);
  });
});

// Connect to MongoDB and start server
const PORT = parseInt(process.env.PORT || '5000');

connectDB().then(() => {
  server.listen(PORT, () => {
    console.log(`
╔══════════════════════════════════════════════════╗
║            InVenTO API Server v2.0               ║
║   AI-Powered Jewellery Store ERP System          ║
╠══════════════════════════════════════════════════╣
║   Port:       ${PORT}                                ║
║   Database:   MongoDB                            ║
║   Socket.IO:  Enabled (Real-time Sync)           ║
║   Mode:       ${(process.env.NODE_ENV || 'development').padEnd(19)}          ║
╚══════════════════════════════════════════════════╝
    `);
  });
}).catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

export { app, server, io };
