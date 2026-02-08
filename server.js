import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { app as firebaseApp } from "./config/firebase.js";
import routes from "./routes/index.js";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
// CORS configuration - support multiple origins for development and production
const allowedOrigins = [
  process.env.FRONTEND_URL || "http://localhost:3000",
  "http://localhost:3000",
  "http://localhost:5173",
  // Firebase frontend URLs
  "https://verified-resumes.firebaseapp.com",
  "https://verified-resumes.web.app",
  // Add your production frontend URL here when available
  process.env.PRODUCTION_FRONTEND_URL
].filter(Boolean); // Remove undefined values

app.use(cors({
  origin: function (origin, callback) {
    // Allow requests with no origin (like mobile apps or curl requests)
    if (!origin) return callback(null, true);
    
    if (allowedOrigins.indexOf(origin) !== -1) {
      callback(null, true);
    } else {
      // In production, you might want to be stricter
      if (process.env.NODE_ENV === 'production') {
        console.warn(`[CORS] Blocked origin: ${origin}`);
        callback(new Error('Not allowed by CORS'));
      } else {
        // In development, allow all origins
        callback(null, true);
      }
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With']
}));

// Body parsing middleware - must be before routes
// Handle JSON bodies
app.use(express.json({ 
  limit: '10mb',
  strict: false, // Allow non-strict JSON
  type: 'application/json'
}));

// Handle URL-encoded bodies
app.use(express.urlencoded({ 
  extended: true, 
  limit: '10mb',
  type: 'application/x-www-form-urlencoded'
}));

// Request logging middleware (for debugging)
app.use((req, res, next) => {
  if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
    console.log(`\n[${req.method}] ${req.path}`);
    console.log('Content-Type:', req.headers['content-type'] || 'not set');
    console.log('Body present:', req.body ? 'Yes' : 'No');
    if (req.body && typeof req.body === 'object') {
      console.log('Body keys:', Object.keys(req.body));
    }
  }
  next();
});

// Health check endpoint
app.get("/", (req, res) => {
  res.json({ 
    message: "Verified Resumes Backend API", 
    status: "running",
    firebase: firebaseApp ? "initialized" : "not initialized"
  });
});

// API Routes
app.use("/api", routes);

// Error handling middleware
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ 
    error: "Something went wrong!", 
    message: err.message 
  });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: "Route not found" });
});

// Start server
app.listen(PORT, '0.0.0.0', () => {
  const serverUrl = process.env.RAILWAY_PUBLIC_DOMAIN 
    ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`
    : process.env.BACKEND_URL || `http://localhost:${PORT}`;
  
  console.log(`🚀 Server is running on port ${PORT}`);
  console.log(`📡 API available at ${serverUrl}`);
  console.log(`🔗 Frontend URL: ${process.env.FRONTEND_URL || "http://localhost:3000"}`);
  console.log(`🌍 Environment: ${process.env.NODE_ENV || "development"}`);
  console.log(`✅ CORS enabled for: ${allowedOrigins.join(", ")}`);
});

export default app;
