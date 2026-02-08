import admin from "firebase-admin";
import dotenv from "dotenv";

dotenv.config();

// Initialize Firebase Admin SDK
let adminApp = null;

try {
  // Check if Firebase Admin is already initialized
  if (admin.apps.length > 0) {
    adminApp = admin.app();
    console.log("[FIREBASE ADMIN] Using existing Firebase Admin instance");
  } else {
    // Option 1: Use base64 encoded service account (Railway-friendly)
    if (process.env.FIREBASE_SERVICE_ACCOUNT_BASE64) {
      try {
        const serviceAccountJson = Buffer.from(
          process.env.FIREBASE_SERVICE_ACCOUNT_BASE64,
          'base64'
        ).toString('utf-8');
        const serviceAccount = JSON.parse(serviceAccountJson);
        adminApp = admin.initializeApp({
          credential: admin.credential.cert(serviceAccount),
          storageBucket: process.env.FIREBASE_STORAGE_BUCKET
        });
        console.log("[FIREBASE ADMIN] Initialized with base64 encoded service account");
      } catch (decodeError) {
        console.error("[FIREBASE ADMIN] Error decoding base64 service account:", decodeError.message);
      }
    }
    // Option 2: Use service account key from environment variable (JSON string)
    else if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
      try {
        const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY);
        adminApp = admin.initializeApp({
          credential: admin.credential.cert(serviceAccount),
          storageBucket: process.env.FIREBASE_STORAGE_BUCKET
        });
        console.log("[FIREBASE ADMIN] Initialized with service account key");
      } catch (parseError) {
        console.error("[FIREBASE ADMIN] Error parsing service account key:", parseError.message);
      }
    }
    // Option 3: Use service account file path
    else if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
      adminApp = admin.initializeApp({
        credential: admin.credential.applicationDefault(),
        storageBucket: process.env.FIREBASE_STORAGE_BUCKET
      });
      console.log("[FIREBASE ADMIN] Initialized with application default credentials");
    }
    // Option 3: Initialize with project ID (will use Application Default Credentials if available)
    else if (process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_STORAGE_BUCKET) {
      try {
        adminApp = admin.initializeApp({
          projectId: process.env.FIREBASE_PROJECT_ID,
          storageBucket: process.env.FIREBASE_STORAGE_BUCKET
        }, 'default');
        console.log("[FIREBASE ADMIN] Initialized with project ID (using Application Default Credentials)");
      } catch (initError) {
        console.warn("[FIREBASE ADMIN] Could not initialize with project ID:", initError.message);
        console.warn("[FIREBASE ADMIN] Storage operations will fail. Please set up Firebase Admin credentials.");
        console.warn("[FIREBASE ADMIN] Options:");
        console.warn("  1. Set FIREBASE_SERVICE_ACCOUNT_KEY environment variable (JSON string)");
        console.warn("  2. Set GOOGLE_APPLICATION_CREDENTIALS to path of service account JSON file");
        console.warn("  3. Run on GCP where Application Default Credentials are available");
      }
    } else {
      console.warn("[FIREBASE ADMIN] Firebase Admin not initialized - storage operations will fail");
      console.warn("[FIREBASE ADMIN] Please configure Firebase Admin credentials");
    }
  }
} catch (error) {
  console.error("[FIREBASE ADMIN] Initialization error:", error.message);
  console.warn("[FIREBASE ADMIN] Storage operations will fail until credentials are configured");
}

export { adminApp, admin };
