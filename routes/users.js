import express from "express";
import { db } from "../config/firebase.js";
import { collection, query, where, getDocs } from "firebase/firestore";

const router = express.Router();

// GET /api/users/me/role - Get current user's role
router.get("/me/role", async (req, res) => {
  try {
    const { email } = req.query;

    if (!email) {
      return res.status(400).json({
        success: false,
        error: "Email is required",
        message: "Please provide email as query parameter: ?email=user@example.com"
      });
    }

    // Find user by email
    const usersQuery = query(
      collection(db, "users"),
      where("email", "==", email.toLowerCase().trim())
    );
    const querySnapshot = await getDocs(usersQuery);

    if (querySnapshot.empty) {
      return res.status(404).json({
        success: false,
        error: "User not found",
        message: `No user found with email: ${email}`
      });
    }

    const userDoc = querySnapshot.docs[0];
    const userData = userDoc.data();

    // Return user role and basic info (without sensitive data)
    res.status(200).json({
      success: true,
      email: userData.email,
      role: userData.role || "USER", // Default to "USER" if role not set
      companyName: userData.companyName || null,
      name: userData.name || null,
      emailVerified: userData.emailVerified || false
    });

  } catch (error) {
    console.error("Error fetching user role:", error);
    res.status(500).json({
      success: false,
      error: "Failed to fetch user role",
      message: error.message
    });
  }
});

// GET /api/users/me - Get current user's full profile (without password)
router.get("/me", async (req, res) => {
  try {
    const { email } = req.query;

    if (!email) {
      return res.status(400).json({
        success: false,
        error: "Email is required",
        message: "Please provide email as query parameter: ?email=user@example.com"
      });
    }

    // Find user by email
    const usersQuery = query(
      collection(db, "users"),
      where("email", "==", email.toLowerCase().trim())
    );
    const querySnapshot = await getDocs(usersQuery);

    if (querySnapshot.empty) {
      return res.status(404).json({
        success: false,
        error: "User not found",
        message: `No user found with email: ${email}`
      });
    }

    const userDoc = querySnapshot.docs[0];
    const userData = userDoc.data();

    // Don't send password back
    const { password: _, ...userWithoutPassword } = userData;

    res.status(200).json({
      success: true,
      user: {
        id: userDoc.id,
        ...userWithoutPassword,
        role: userData.role || "USER", // Default to "USER" if role not set
        createdAt: userData.createdAt?.toDate?.()?.toISOString() || userData.createdAt,
        updatedAt: userData.updatedAt?.toDate?.()?.toISOString() || userData.updatedAt
      }
    });

  } catch (error) {
    console.error("Error fetching user profile:", error);
    res.status(500).json({
      success: false,
      error: "Failed to fetch user profile",
      message: error.message
    });
  }
});

export default router;
