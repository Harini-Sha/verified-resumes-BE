import express from "express";
import bcrypt from "bcryptjs";
import { db } from "../config/firebase.js";
import { collection, addDoc, query, where, getDocs, Timestamp } from "firebase/firestore";

const router = express.Router();

// Password hashing configuration
const SALT_ROUNDS = 12; // Higher rounds = more secure but slower (12 is a good balance)

// POST /api/auth/register - Register a new user
router.post("/register", async (req, res) => {
  try {
    const { name, email, password } = req.body;

    // Validate required fields
    if (!name || !email || !password) {
      return res.status(400).json({
        error: "Missing required fields",
        required: ["name", "email", "password"]
      });
    }

    // Validate password strength
    if (password.length < 8) {
      return res.status(400).json({
        error: "Password must be at least 8 characters long"
      });
    }

    // Check if user already exists
    const usersQuery = query(
      collection(db, "users"),
      where("email", "==", email.toLowerCase().trim())
    );
    const existingUsers = await getDocs(usersQuery);

    if (!existingUsers.empty) {
      return res.status(409).json({
        error: "User already exists with this email"
      });
    }

    // Hash password before storing
    const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);

    // Create user document
    const userData = {
      name: name.trim(),
      email: email.toLowerCase().trim(),
      password: hashedPassword, // Store hashed password (one-way encryption)
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    };

    // Add to Firestore
    const docRef = await addDoc(collection(db, "users"), userData);

    // Don't send password back
    const { password: _, ...userWithoutPassword } = userData;

    res.status(201).json({
      success: true,
      message: "User registered successfully",
      user: {
        id: docRef.id,
        ...userWithoutPassword,
        createdAt: userData.createdAt.toDate().toISOString()
      }
    });
  } catch (error) {
    console.error("Error registering user:", error);
    res.status(500).json({
      error: "Failed to register user",
      message: error.message
    });
  }
});

// POST /api/auth/login - Login user
router.post("/login", async (req, res) => {
  try {
    const { email, password } = req.body;

    // Validate required fields
    if (!email || !password) {
      return res.status(400).json({
        error: "Missing required fields",
        required: ["email", "password"]
      });
    }

    // Basic password validation
    if (password.length === 0) {
      return res.status(400).json({
        error: "Password cannot be empty"
      });
    }

    // Find user by email
    const usersQuery = query(
      collection(db, "users"),
      where("email", "==", email.toLowerCase().trim())
    );
    const querySnapshot = await getDocs(usersQuery);

    if (querySnapshot.empty) {
      return res.status(401).json({
        error: "Invalid email or password"
      });
    }

    const userDoc = querySnapshot.docs[0];
    const userData = userDoc.data();

    // Verify password using bcrypt.compare (compares plain text with hash)
    const isPasswordValid = await bcrypt.compare(password, userData.password);
    
    if (!isPasswordValid) {
      return res.status(401).json({
        error: "Invalid email or password"
      });
    }

    // Don't send password back
    const { password: _, ...userWithoutPassword } = userData;

    res.status(200).json({
      success: true,
      message: "Login successful",
      user: {
        id: userDoc.id,
        ...userWithoutPassword,
        createdAt: userData.createdAt?.toDate?.()?.toISOString() || userData.createdAt
      }
    });
  } catch (error) {
    console.error("Error logging in:", error);
    res.status(500).json({
      error: "Failed to login",
      message: error.message
    });
  }
});

// GET /api/auth/verify - Verify user (optional endpoint)
router.get("/verify", async (req, res) => {
  try {
    const { email } = req.query;

    if (!email) {
      return res.status(400).json({
        error: "Email is required"
      });
    }

    const usersQuery = query(
      collection(db, "users"),
      where("email", "==", email.toLowerCase().trim())
    );
    const querySnapshot = await getDocs(usersQuery);

    if (querySnapshot.empty) {
      return res.status(404).json({
        error: "User not found"
      });
    }

    const userDoc = querySnapshot.docs[0];
    const userData = userDoc.data();
    const { password: _, ...userWithoutPassword } = userData;

    res.status(200).json({
      success: true,
      user: {
        id: userDoc.id,
        ...userWithoutPassword
      }
    });
  } catch (error) {
    console.error("Error verifying user:", error);
    res.status(500).json({
      error: "Failed to verify user",
      message: error.message
    });
  }
});

export default router;
