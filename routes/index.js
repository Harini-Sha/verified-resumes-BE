import express from "express";
import jobsRoutes from "./jobs.js";
import authRoutes from "./auth.js";

const router = express.Router();

// Health check
router.get("/health", (req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

// Test endpoint
router.get("/test", (req, res) => {
  res.json({ message: "Backend is connected!" });
});

// API Routes
router.use("/jobs", jobsRoutes);
router.use("/auth", authRoutes);

export default router;
