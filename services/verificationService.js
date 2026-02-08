import { db } from "../config/firebase.js";
import { collection, addDoc, query, where, getDocs, Timestamp, getDoc, doc, updateDoc, deleteDoc } from "firebase/firestore";
import { generateVerificationCode, sendVerificationEmail } from "./emailService.js";

// Verification code expiration time (10 minutes)
const VERIFICATION_CODE_EXPIRY_MINUTES = 10;

/**
 * Create and send verification code
 * @param {string} email - User email
 * @param {string} type - 'registration' or 'login'
 * @returns {Promise<Object>} Verification code info
 */
export async function createVerificationCode(email, type = "registration") {
  try {
    const code = generateVerificationCode();
    const expiresAt = new Date();
    expiresAt.setMinutes(expiresAt.getMinutes() + VERIFICATION_CODE_EXPIRY_MINUTES);

    // Store verification code in Firestore
    const verificationData = {
      email: email.toLowerCase().trim(),
      code: code,
      type: type, // 'registration' or 'login'
      expiresAt: Timestamp.fromDate(expiresAt),
      createdAt: Timestamp.now(),
      used: false
    };

    const docRef = await addDoc(collection(db, "verificationCodes"), verificationData);

    // Send verification email - throw error if it fails so caller knows
    try {
      console.log(`📧 Sending ${type} verification email to: ${email}`);
      await sendVerificationEmail(email, code, type);
      console.log(`✅ Verification email sent successfully to: ${email}`);
    } catch (emailError) {
      // Log detailed error but still throw it so caller can handle
      console.error(`❌ Failed to send ${type} verification email to ${email}:`, emailError.message);
      console.error("   Error details:", emailError);
      // Re-throw so the caller knows email failed
      throw emailError;
    }

    return {
      success: true,
      verificationId: docRef.id,
      code: code, // In production, don't return the code
      expiresAt: expiresAt.toISOString(),
      message: "Verification code sent to your email"
    };
  } catch (error) {
    console.error("Error creating verification code:", error);
    throw new Error(`Failed to create verification code: ${error.message}`);
  }
}

/**
 * Verify a code for an email
 * @param {string} email - User email
 * @param {string} code - Verification code
 * @param {string} type - 'registration' or 'login'
 * @returns {Promise<Object>} Verification result
 */
export async function verifyCode(email, code, type = "registration") {
  try {
    const now = Timestamp.now();

    // Find verification code
    const codesQuery = query(
      collection(db, "verificationCodes"),
      where("email", "==", email.toLowerCase().trim()),
      where("code", "==", code),
      where("type", "==", type),
      where("used", "==", false)
    );

    const querySnapshot = await getDocs(codesQuery);

    if (querySnapshot.empty) {
      return {
        success: false,
        valid: false,
        message: "Invalid or expired verification code"
      };
    }

    const codeDoc = querySnapshot.docs[0];
    const codeData = codeDoc.data();

    // Check if code has expired
    if (codeData.expiresAt.toMillis() < now.toMillis()) {
      // Mark as used (expired)
      await updateDoc(doc(db, "verificationCodes", codeDoc.id), {
        used: true
      });

      return {
        success: false,
        valid: false,
        message: "Verification code has expired"
      };
    }

    // Mark code as used
    await updateDoc(doc(db, "verificationCodes", codeDoc.id), {
      used: true,
      verifiedAt: Timestamp.now()
    });

    return {
      success: true,
      valid: true,
      message: "Verification code verified successfully"
    };
  } catch (error) {
    console.error("Error verifying code:", error);
    throw new Error(`Failed to verify code: ${error.message}`);
  }
}

/**
 * Clean up expired verification codes (can be run as a cron job)
 */
export async function cleanupExpiredCodes() {
  try {
    const now = Timestamp.now();
    const expiredCodesQuery = query(
      collection(db, "verificationCodes"),
      where("expiresAt", "<", now)
    );

    const querySnapshot = await getDocs(expiredCodesQuery);
    const deletePromises = querySnapshot.docs.map(doc => deleteDoc(doc.ref));
    
    await Promise.all(deletePromises);
    
    console.log(`Cleaned up ${querySnapshot.size} expired verification codes`);
    return querySnapshot.size;
  } catch (error) {
    console.error("Error cleaning up expired codes:", error);
    throw error;
  }
}
