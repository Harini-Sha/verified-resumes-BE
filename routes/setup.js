import express from "express";
import bcrypt from "bcryptjs";
import { db } from "../config/firebase.js";
import { collection, addDoc, query, where, getDocs, Timestamp } from "firebase/firestore";

const router = express.Router();

// Password hashing configuration
const SALT_ROUNDS = 12; // Higher rounds = more secure but slower (12 is a good balance)

// POST /api/setup/admin - Create the first admin user for a company (one admin per company)
router.post("/admin", async (req, res) => {
  try {
    // Step 1: Validate request body
    const { email, password, setupKey, companyName } = req.body;

    if (!email || !password || !setupKey || !companyName) {
      return res.status(400).json({
        success: false,
        error: "Email, password, setup key, and company name are required",
        required: ["email", "password", "setupKey", "companyName"]
      });
    }

    // Step 2: Check if admin already exists for this specific company
    const adminQuery = query(
      collection(db, "users"),
      where("role", "==", "ADMIN"),
      where("companyName", "==", companyName.trim())
    );
    const adminSnapshot = await getDocs(adminQuery);

    if (!adminSnapshot.empty) {
      // Admin already exists for this company
      return res.status(403).json({
        success: false,
        error: `Admin setup is disabled for ${companyName}. An admin account already exists for this company.`,
        companyName: companyName.trim()
      });
    }

    // Step 3: Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return res.status(400).json({
        success: false,
        error: "Invalid email format"
      });
    }

    // Step 4: Validate password strength
    if (password.length < 8) {
      return res.status(400).json({
        success: false,
        error: "Password must be at least 8 characters"
      });
    }

    // Step 5: Validate setup key against environment variable
    const validSetupKey = process.env.INIT_ADMIN_SECRET;

    if (!validSetupKey) {
      console.error("ERROR: INIT_ADMIN_SECRET is not set in environment variables");
      return res.status(500).json({
        success: false,
        error: "Server configuration error"
      });
    }

    if (setupKey !== validSetupKey) {
      return res.status(400).json({
        success: false,
        error: "Invalid setup key"
      });
    }

    // Step 6: Check if email already exists (even if not admin)
    const usersQuery = query(
      collection(db, "users"),
      where("email", "==", email.toLowerCase().trim())
    );
    const existingUsers = await getDocs(usersQuery);

    if (!existingUsers.empty) {
      return res.status(409).json({
        success: false,
        error: "Email already registered"
      });
    }

    // Step 7: Hash password securely
    const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);

    // Step 8: Create admin user for the specified company
    const adminUserData = {
      email: email.toLowerCase().trim(),
      password: hashedPassword,
      role: "ADMIN",
      name: "Admin", // Default name, can be updated later
      companyName: companyName.trim(), // Company name from request
      emailVerified: true,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    };

    // Add to Firestore
    const docRef = await addDoc(collection(db, "users"), adminUserData);

    // Log successful admin creation (for audit trail)
    console.log(`[ADMIN SETUP] Admin account created successfully`);
    console.log(`[ADMIN SETUP] Email: ${email.toLowerCase().trim()}`);
    console.log(`[ADMIN SETUP] Company: ${companyName.trim()}`);
    console.log(`[ADMIN SETUP] Admin ID: ${docRef.id}`);
    console.log(`[ADMIN SETUP] IP: ${req.ip || req.connection.remoteAddress}`);

    // Step 9: Return success response (without sensitive data)
    res.status(200).json({
      success: true,
      message: `Admin account created successfully for ${companyName.trim()}`,
      companyName: companyName.trim(),
      adminEmail: email.toLowerCase().trim()
    });

  } catch (error) {
    console.error("[ADMIN SETUP] Error creating admin account:", error);

    // Handle duplicate email error (shouldn't happen due to check above, but just in case)
    if (error.code === 11000 || error.message?.includes("duplicate")) {
      return res.status(409).json({
        success: false,
        error: "Email already registered"
      });
    }

    res.status(500).json({
      success: false,
      error: "Internal server error"
    });
  }
});

export default router;
