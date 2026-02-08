import express from "express";
import bcrypt from "bcryptjs";
import { db } from "../config/firebase.js";
import { collection, addDoc, query, where, getDocs, Timestamp, getDoc, doc, updateDoc } from "firebase/firestore";
import { createVerificationCode, verifyCode } from "../services/verificationService.js";

const router = express.Router();

// Password hashing configuration
const SALT_ROUNDS = 12; // Higher rounds = more secure but slower (12 is a good balance)

// POST /api/auth/register - Register a new user
router.post("/register", async (req, res) => {
  try {
    const { name, email, password, companyName } = req.body;

    // Validate required fields
    if (!name || !email || !password || !companyName) {
      return res.status(400).json({
        error: "Missing required fields",
        required: ["name", "email", "password", "companyName"]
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

    // Generate and send verification code
    let verificationResult;
    try {
      verificationResult = await createVerificationCode(email.toLowerCase().trim(), "registration");
      console.log(`✅ Verification code sent to ${email}`);
    } catch (emailError) {
      console.error("Failed to send verification email:", emailError);
      return res.status(500).json({
        error: "Failed to send verification email",
        message: emailError.message
      });
    }

    // Hash password before storing
    const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);

    // Create user document (email not verified yet)
    const userData = {
      name: name.trim(),
      email: email.toLowerCase().trim(),
      password: hashedPassword, // Store hashed password (one-way encryption)
      companyName: companyName.trim(), // Store company name for filtering applicants
      role: "USER", // Default role for regular users
      emailVerified: false, // Email verification required
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    };

    // Add to Firestore
    const docRef = await addDoc(collection(db, "users"), userData);

    // Don't send password back
    const { password: _, ...userWithoutPassword } = userData;

    res.status(201).json({
      success: true,
      message: "Registration successful. Please check your email for verification code.",
      verificationId: verificationResult.verificationId,
      expiresAt: verificationResult.expiresAt,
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

// POST /api/auth/verify-email - Verify email with verification code
router.post("/verify-email", async (req, res) => {
  try {
    const { email, code } = req.body;

    if (!email || !code) {
      return res.status(400).json({
        error: "Email and verification code are required"
      });
    }

    const normalizedEmail = email.toLowerCase().trim();

    console.log(`[VERIFY EMAIL] Attempting to verify email: ${normalizedEmail} with code: ${code}`);

    // Verify the code first
    const verificationResult = await verifyCode(normalizedEmail, code, "registration");

    if (!verificationResult.valid) {
      console.log(`[VERIFY EMAIL] Code verification failed: ${verificationResult.message}`);
      return res.status(400).json({
        error: "Invalid verification code",
        message: verificationResult.message
      });
    }

    console.log(`[VERIFY EMAIL] Code verified successfully for: ${normalizedEmail}`);

    // Return success immediately - don't wait for user update
    res.status(200).json({
      success: true,
      message: "Email verified successfully",
      email: normalizedEmail
    });

    // Update user's emailVerified status in the background (don't await)
    (async () => {
      try {
        const usersQuery = query(
          collection(db, "users"),
          where("email", "==", normalizedEmail)
        );
        const querySnapshot = await getDocs(usersQuery);

        if (!querySnapshot.empty) {
          const userDoc = querySnapshot.docs[0];
          await updateDoc(doc(db, "users", userDoc.id), {
            emailVerified: true,
            updatedAt: Timestamp.now()
          });
          console.log(`[VERIFY EMAIL] Updated emailVerified for user: ${userDoc.id}`);
        } else {
          console.log(`[VERIFY EMAIL] User not found for email: ${normalizedEmail} - code was valid, user will be created on next registration`);
        }
      } catch (updateError) {
        console.error(`[VERIFY EMAIL] Error updating user in background:`, updateError.message);
        // Don't throw - we already returned success
      }
    })();

  } catch (error) {
    console.error("Error verifying email:", error);
    res.status(500).json({
      error: "Failed to verify email",
      message: error.message
    });
  }
});

// POST /api/auth/resend-verification - Resend verification code
router.post("/resend-verification", async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        error: "Email is required"
      });
    }

    const normalizedEmail = email.toLowerCase().trim();

    // Check if user exists (optional check - allow resending even if user doesn't exist yet)
    // This is useful if registration email failed to send
    const usersQuery = query(
      collection(db, "users"),
      where("email", "==", normalizedEmail)
    );
    const querySnapshot = await getDocs(usersQuery);

    // If user exists, check if already verified
    if (!querySnapshot.empty) {
      const userDoc = querySnapshot.docs[0];
      const userData = userDoc.data();

      // Check if already verified
      if (userData.emailVerified) {
        return res.status(400).json({
          error: "Email already verified",
          message: "This email address has already been verified. You can proceed to login."
        });
      }
    }
    // If user doesn't exist, we still allow resending code
    // This handles cases where registration succeeded but email failed

    // Generate and send new verification code
    // This works even if user doesn't exist yet (useful if registration email failed)
    try {
      const verificationResult = await createVerificationCode(normalizedEmail, "registration");

      res.status(200).json({
        success: true,
        message: "Verification code sent to your email",
        verificationId: verificationResult.verificationId,
        expiresAt: verificationResult.expiresAt,
        email: normalizedEmail
      });
    } catch (emailError) {
      console.error("Error sending verification email:", emailError);
      return res.status(500).json({
        error: "Failed to send verification email",
        message: emailError.message
      });
    }
  } catch (error) {
    console.error("Error resending verification code:", error);
    res.status(500).json({
      error: "Failed to resend verification code",
      message: error.message
    });
  }
});

// GET /api/auth/verify - Check user by email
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
