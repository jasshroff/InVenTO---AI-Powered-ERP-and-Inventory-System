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

const app = express();
const server = http.createServer(app);

// 2. Parse allowed origins from .env
const envOrigins = process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : [];
const allowedOrigins = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://192.168.1.102:5173', // Added your local IP explicitly
  ...envOrigins
];

// 3. Socket.io setup
const io = new SocketIOServer(server, {
  cors: {
    origin: (origin, callback) => {
      // In development, allow all origins for easy debugging
      if (!origin || allowedOrigins.includes(origin) || process.env.NODE_ENV === 'development') {
        callback(null, true);
      } else {
        callback(new Error('Not allowed by CORS'));
      }
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    credentials: true
  },
});

// 4. Middleware
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin) || process.env.NODE_ENV === 'development') {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.set('io', io);

// 5. Routes
app.use('/api/auth', authRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/staff', staffRoutes);
app.use('/api/tags', tagRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/accounting', accountingRoutes);
app.use('/api/messaging', messagingRoutes);

app.get('/api/health', (_req, res) => {
  res.json({ 
    status: 'OK', 
    database: 'Connected', 
    timestamp: new Date().toISOString()
  });
});

app.use(errorHandler);

// 6. Socket Logic
io.on('connection', (socket) => {
  console.log(`🔌 Client connected: ${socket.id}`);
  socket.on('disconnect', () => console.log(`🔌 Client disconnected`));
});

// 7. Start Procedure
const PORT = parseInt(process.env.PORT || '5000');

const startServer = async () => {
  try {
    await connectDB();
    
    // Use server.listen (NOT app.listen) and bind to 0.0.0.0
    server.listen(PORT, '0.0.0.0', () => {
      console.log(`
      ╔══════════════════════════════════════════════════╗
      ║            InVenTO API Server v2.0               ║
      ╠══════════════════════════════════════════════════╣
      ║   Port:       ${PORT}                                ║
      ║   Network:    Accessible at http://192.168.1.102:${PORT} ║
      ╚══════════════════════════════════════════════════╝
      `);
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

startServer();

export { app, server, io };