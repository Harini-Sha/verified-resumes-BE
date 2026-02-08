import express from "express";
import jobsRoutes from "./jobs.js";
import authRoutes from "./auth.js";
import applicationsRoutes from "./applications.js";
import setupRoutes from "./setup.js";
import usersRoutes from "./users.js";
import previousCompanyVerificationsRoutes from "./previousCompanyVerifications.js";
import currentCompanyVerificationsRoutes from "./currentCompanyVerifications.js";
import resumesRoutes from "./resumes.js";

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
router.use("/applications", applicationsRoutes);
router.use("/setup", setupRoutes);
router.use("/users", usersRoutes);
router.use("/previous-company-verifications", previousCompanyVerificationsRoutes);
router.use("/current-company-verifications", currentCompanyVerificationsRoutes);
router.use("/resumes", resumesRoutes);

export default router;
