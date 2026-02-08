import express from "express";
import { db } from "../config/firebase.js";
import { admin } from "../config/firebaseAdmin.js";
import { collection, addDoc, getDocs, query, where, Timestamp, getDoc, doc, updateDoc, arrayUnion } from "firebase/firestore";
import nodemailer from "nodemailer";
import { Resend } from "resend";
import dotenv from "dotenv";

dotenv.config();

// Initialize Resend if API key is provided
const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;

// Create reusable transporter object using SMTP transport
const createTransporter = () => {
  return nodemailer.createTransport({
    service: process.env.EMAIL_SERVICE || "gmail",
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASSWORD,
    },
  });
};

// Helper function to send email
async function sendEmail(to, subject, html) {
  try {
    // Option 1: Use Resend (recommended)
    if (resend && process.env.RESEND_API_KEY) {
      const fromEmail = process.env.RESEND_FROM_EMAIL || "noreply@resend.dev";
      const result = await resend.emails.send({
        from: fromEmail,
        to: to,
        subject: subject,
        html: html,
      });
      return { success: true, messageId: result.id };
    }

    // Option 2: Use Nodemailer (SMTP)
    const transporter = createTransporter();
    const info = await transporter.sendMail({
      from: process.env.EMAIL_USER,
      to: to,
      subject: subject,
      html: html,
    });
    return { success: true, messageId: info.messageId };
  } catch (error) {
    console.error("Error sending email:", error);
    throw error;
  }
}

const router = express.Router();

// Helper function to get user's company name by email
async function getUserCompanyName(userEmail) {
  try {
    const usersQuery = query(
      collection(db, "users"),
      where("email", "==", userEmail.toLowerCase().trim())
    );
    const querySnapshot = await getDocs(usersQuery);
    
    if (!querySnapshot.empty) {
      const userData = querySnapshot.docs[0].data();
      return userData.companyName || null;
    }
    return null;
  } catch (error) {
    console.error("Error fetching user company name:", error);
    return null;
  }
}

// Helper function to filter parsedResume to show only relevant company entry
function filterParsedResumeForCompany(parsedResume, companyName) {
  if (!parsedResume || !companyName || !parsedResume.companies) {
    return parsedResume;
  }

  // Normalize company name for comparison (lowercase, remove common suffixes)
  const normalizeCompanyName = (name) => {
    if (!name) return '';
    return name.toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/\b(inc|llc|ltd|corp|corporation|company|co)\b\.?/gi, '')
      .trim();
  };

  const normalizedTargetCompany = normalizeCompanyName(companyName);

  // Find matching company entry (fuzzy match)
  const matchingCompany = parsedResume.companies.find(company => {
    const normalizedCompany = normalizeCompanyName(company.company);
    // Exact match or contains target company name
    return normalizedCompany === normalizedTargetCompany ||
           normalizedCompany.includes(normalizedTargetCompany) ||
           normalizedTargetCompany.includes(normalizedCompany);
  });

  if (!matchingCompany) {
    // If no match found, return null or empty companies array
    return {
      ...parsedResume,
      companies: [],
      note: `No matching company entry found for "${companyName}" in parsed resume`
    };
  }

  // Return filtered parsedResume with only the matching company
  return {
    ...parsedResume,
    companies: [matchingCompany],
    skills: parsedResume.skills || [], // Keep skills as they're relevant
    education: parsedResume.education || "" // Keep education as it's relevant
  };
}

// Export function to create verification (used by applications route)
export async function createCurrentCompanyVerification(data) {
  try {
    const {
      applicationId,
      applicantEmail,
      applicantName,
      currentCompanyName,
      currentDesignation,
      yearsOfExperience,
      resumeUrl,
      resumeText,
      resumeFileName,
      applyingToCompanyName,
      jobId,
      jobTitle
    } = data;

    // Check if verification already exists
    const existingQuery = query(
      collection(db, "currentCompanyVerifications"),
      where("applicationId", "==", applicationId),
      where("currentCompanyName", "==", currentCompanyName.trim())
    );
    const existingSnapshot = await getDocs(existingQuery);

    if (!existingSnapshot.empty) {
      console.log(`[CURRENT COMPANY] Verification already exists for application ${applicationId}`);
      return { verificationId: existingSnapshot.docs[0].id };
    }

    // Fetch parsedResume from application if available
    let parsedResume = null;
    if (applicationId) {
      try {
        const appDoc = await getDoc(doc(db, "applications", applicationId));
        if (appDoc.exists()) {
          parsedResume = appDoc.data().parsedResume || null;
          if (parsedResume) {
            console.log(`[CURRENT COMPANY] Fetched parsedResume from application: ${parsedResume.companies?.length || 0} companies`);
          }
        }
      } catch (error) {
        console.warn(`[CURRENT COMPANY] Could not fetch parsedResume from application:`, error.message);
      }
    }

    // Get company email from users collection (if a user from that company is registered)
    // For now, we'll use a placeholder or require it to be set manually
    const verificationData = {
      applicationId: applicationId,
      applicantEmail: applicantEmail.toLowerCase().trim(),
      applicantName: applicantName || "",
      currentCompanyName: currentCompanyName.trim(),
      currentCompanyEmail: "", // Will be set when company registers or manually
      currentDesignation: currentDesignation || "",
      yearsOfExperience: yearsOfExperience || "",
      applyingToCompanyName: applyingToCompanyName || "",
      jobId: jobId,
      jobTitle: jobTitle || "",
      resumeUrl: resumeUrl || "",
      resumeText: resumeText || "",
      resumeFileName: resumeFileName || "",
      parsedResume: parsedResume || null, // Include parsed resume data from application
      verified: false,
      verifiedBy: null,
      verifiedByEmail: null,
      verifiedAt: null,
      comments: [],
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    };

    const docRef = await addDoc(collection(db, "currentCompanyVerifications"), verificationData);
    console.log(`[CURRENT COMPANY] Created verification ${docRef.id} for company ${currentCompanyName}`);

    // Also create mapping for easier querying
    const mappingData = {
      applicantEmail: applicantEmail.toLowerCase().trim(),
      applicantName: applicantName || "",
      currentCompanyName: currentCompanyName.trim(),
      applicationId: applicationId,
      verificationId: docRef.id,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    };

    await addDoc(collection(db, "currentCompanyMappings"), mappingData);

    return { verificationId: docRef.id };
  } catch (error) {
    console.error("Error creating current company verification:", error);
    throw error;
  }
}

// POST /api/current-company-verifications - Create a verification request manually
router.post("/", async (req, res) => {
  try {
    const {
      applicationId,
      applicantEmail,
      applicantName,
      currentCompanyName,
      currentCompanyEmail,
      currentDesignation,
      yearsOfExperience,
      resumeUrl,
      resumeText,
      resumeFileName
    } = req.body;

    if (!applicationId || !currentCompanyName || !applicantEmail) {
      return res.status(400).json({
        error: "Missing required fields",
        required: ["applicationId", "currentCompanyName", "applicantEmail"]
      });
    }

    const result = await createCurrentCompanyVerification({
      applicationId,
      applicantEmail,
      applicantName,
      currentCompanyName,
      currentDesignation,
      yearsOfExperience,
      resumeUrl,
      resumeText,
      resumeFileName,
      applyingToCompanyName: "",
      jobId: "",
      jobTitle: ""
    });

    res.status(201).json({
      success: true,
      message: "Current company verification request created successfully",
      verificationId: result.verificationId
    });
  } catch (error) {
    console.error("Error creating verification request:", error);
    res.status(500).json({
      error: "Failed to create verification request",
      message: error.message
    });
  }
});

// GET /api/current-company-verifications/company/:companyEmail - Get all verification requests for a current company
// This is the main endpoint for the current company's UI
router.get("/company/:companyEmail", async (req, res) => {
  try {
    const { companyEmail } = req.params;
    const { status, companyName } = req.query; // Optional filter: 'pending', 'verified', 'all', and companyName

    let companyNameToUse = companyName;
    let filterUsed = "email";
    
    // If companyName not provided, try to get it from user registration
    if (!companyNameToUse) {
      console.log(`[CURRENT COMPANY] Company name not provided, fetching from user registration for: ${companyEmail}`);
      const userCompanyName = await getUserCompanyName(companyEmail);
      if (userCompanyName) {
        companyNameToUse = userCompanyName;
        console.log(`[CURRENT COMPANY] Found company name from registration: ${userCompanyName}`);
      } else {
        console.log(`[CURRENT COMPANY] No company name found for email: ${companyEmail}`);
      }
    }
    
    // Query the mapping collection first
    let mappingsQuery;
    if (companyNameToUse) {
      console.log(`[CURRENT COMPANY] Querying mappings by companyName: ${companyNameToUse}`);
      mappingsQuery = query(
        collection(db, "currentCompanyMappings"),
        where("currentCompanyName", "==", companyNameToUse.trim())
      );
      filterUsed = "companyName";
    } else {
      console.log(`[CURRENT COMPANY] Querying mappings by email: ${companyEmail}`);
      // Note: We don't have email in mappings, so we'll query verifications directly
      mappingsQuery = query(
        collection(db, "currentCompanyVerifications"),
        where("currentCompanyEmail", "==", companyEmail.toLowerCase().trim())
      );
      filterUsed = "email";
    }
    
    const mappingsSnapshot = await getDocs(mappingsQuery);
    console.log(`[CURRENT COMPANY] Found ${mappingsSnapshot.size} mapping(s) using filter: ${filterUsed}`);

    // Collect verification IDs from mappings or use direct documents
    const verificationIds = [];
    const mappings = [];
    
    if (filterUsed === "companyName") {
      mappingsSnapshot.forEach((doc) => {
        const mappingData = doc.data();
        if (mappingData.verificationId) {
          verificationIds.push(mappingData.verificationId);
        }
        mappings.push({
          mappingId: doc.id,
          ...mappingData,
          createdAt: mappingData.createdAt?.toDate?.()?.toISOString() || null,
          updatedAt: mappingData.updatedAt?.toDate?.()?.toISOString() || null
        });
      });
    } else {
      // Direct verification documents
      mappingsSnapshot.forEach((doc) => {
        verificationIds.push(doc.id);
      });
    }

    // Fetch verification documents
    const verifications = [];
    for (const verificationId of verificationIds) {
      if (!verificationId) continue;
      
      try {
        const verificationDoc = await getDoc(doc(db, "currentCompanyVerifications", verificationId));
        if (verificationDoc.exists()) {
          const data = verificationDoc.data();
          
          // Filter by status if provided
          if (status && status !== 'all') {
            const isVerified = data.verified || false;
            if (status === 'verified' && !isVerified) continue;
            if (status === 'pending' && isVerified) continue;
          }

          const formattedComments = (data.comments || []).map(comment => ({
            ...comment,
            createdAt: comment.createdAt?.toDate?.()?.toISOString() || comment.createdAt || new Date().toISOString(),
            updatedAt: comment.updatedAt?.toDate?.()?.toISOString() || comment.updatedAt || null
          }));

          // Fetch parsedResume from application if available
          let parsedResume = data.parsedResume || null;
          if (!parsedResume && data.applicationId) {
            try {
              const appDoc = await getDoc(doc(db, "applications", data.applicationId));
              if (appDoc.exists()) {
                parsedResume = appDoc.data().parsedResume || null;
              }
            } catch (error) {
              // Silently fail for list endpoints
            }
          }

          // Filter parsedResume to show only the current company's entry
          if (parsedResume && data.currentCompanyName) {
            parsedResume = filterParsedResumeForCompany(parsedResume, data.currentCompanyName);
          }

          verifications.push({
            id: verificationDoc.id,
            applicationId: data.applicationId,
            applicantEmail: data.applicantEmail,
            applicantName: data.applicantName,
            currentCompanyName: data.currentCompanyName,
            currentCompanyEmail: data.currentCompanyEmail || "",
            currentDesignation: data.currentDesignation || "",
            yearsOfExperience: data.yearsOfExperience || "",
            applyingToCompanyName: data.applyingToCompanyName || "",
            jobId: data.jobId || "",
            jobTitle: data.jobTitle || "",
            resumeUrl: data.resumeUrl || "",
            resumeText: data.resumeText || "",
            resumeFileName: data.resumeFileName || "",
            parsedResume: parsedResume || null, // Include parsed resume data with companies JSON
            verified: data.verified || false,
            verifiedBy: data.verifiedBy || null,
            verifiedByEmail: data.verifiedByEmail || null,
            verifiedAt: data.verifiedAt?.toDate?.()?.toISOString() || null,
            comments: formattedComments,
            createdAt: data.createdAt?.toDate?.()?.toISOString() || data.createdAt || new Date().toISOString(),
            updatedAt: data.updatedAt?.toDate?.()?.toISOString() || data.updatedAt || null
          });
        }
      } catch (error) {
        console.error(`[CURRENT COMPANY] Error fetching verification ${verificationId}:`, error);
      }
    }

    console.log(`[CURRENT COMPANY] Found ${verifications.length} verification(s) from ${mappingsSnapshot.size} mapping(s)`);

    // Sort by created date (newest first)
    verifications.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    // Separate into pending and verified
    const pending = verifications.filter(v => !v.verified);
    const verified = verifications.filter(v => v.verified);

    const finalCompanyName = verifications.length > 0 
      ? verifications[0].currentCompanyName 
      : (companyNameToUse || null);

    console.log(`[CURRENT COMPANY] Returning ${verifications.length} verification(s) (${pending.length} pending, ${verified.length} verified)`);

    if (verifications.length === 0) {
      return res.status(200).json({
        success: true,
        companyEmail: companyEmail,
        companyName: finalCompanyName,
        filterBy: filterUsed,
        count: 0,
        pendingCount: 0,
        verifiedCount: 0,
        verifications: [],
        pending: [],
        verified: [],
        message: `No verification requests found for ${filterUsed === 'companyName' ? `company "${finalCompanyName || 'unknown'}"` : `email "${companyEmail}"`}.`
      });
    }

    res.status(200).json({
      success: true,
      companyEmail: companyEmail,
      companyName: finalCompanyName,
      filterBy: filterUsed,
      count: verifications.length,
      pendingCount: pending.length,
      verifiedCount: verified.length,
      verifications: verifications,
      pending: pending,
      verified: verified
    });
  } catch (error) {
    console.error("Error fetching verifications:", error);
    res.status(500).json({
      error: "Failed to fetch verifications",
      message: error.message
    });
  }
});

// GET /api/current-company-verifications/by-company-name/:companyName - Get by company name
router.get("/by-company-name/:companyName", async (req, res) => {
  try {
    const { companyName } = req.params;
    const { status } = req.query;

    console.log(`[CURRENT COMPANY] Fetching verifications for company: ${companyName}`);

    const mappingsQuery = query(
      collection(db, "currentCompanyMappings"),
      where("currentCompanyName", "==", companyName.trim())
    );
    const mappingsSnapshot = await getDocs(mappingsQuery);
    console.log(`[CURRENT COMPANY] Found ${mappingsSnapshot.size} mapping(s) for ${companyName}`);

    const verificationIds = [];
    mappingsSnapshot.forEach((doc) => {
      const mappingData = doc.data();
      if (mappingData.verificationId) {
        verificationIds.push(mappingData.verificationId);
      }
    });

    const verifications = [];
    for (const verificationId of verificationIds) {
      try {
        const verificationDoc = await getDoc(doc(db, "currentCompanyVerifications", verificationId));
        if (verificationDoc.exists()) {
          const data = verificationDoc.data();
          
          if (status && status !== 'all') {
            const isVerified = data.verified || false;
            if (status === 'verified' && !isVerified) continue;
            if (status === 'pending' && isVerified) continue;
          }

          const formattedComments = (data.comments || []).map(comment => ({
            ...comment,
            createdAt: comment.createdAt?.toDate?.()?.toISOString() || comment.createdAt || new Date().toISOString(),
            updatedAt: comment.updatedAt?.toDate?.()?.toISOString() || comment.updatedAt || null
          }));

          // Fetch parsedResume from application if available
          let parsedResume = data.parsedResume || null;
          if (!parsedResume && data.applicationId) {
            try {
              const appDoc = await getDoc(doc(db, "applications", data.applicationId));
              if (appDoc.exists()) {
                parsedResume = appDoc.data().parsedResume || null;
                if (parsedResume) {
                  console.log(`[CURRENT COMPANY] Fetched parsedResume from application ${data.applicationId}: ${parsedResume.companies?.length || 0} companies`);
                }
              }
            } catch (error) {
              console.warn(`[CURRENT COMPANY] Could not fetch parsedResume from application:`, error.message);
            }
          }

          // Filter parsedResume to show only the current company's entry
          if (parsedResume && data.currentCompanyName) {
            parsedResume = filterParsedResumeForCompany(parsedResume, data.currentCompanyName);
            console.log(`[CURRENT COMPANY] Filtered parsedResume for company "${data.currentCompanyName}": ${parsedResume.companies?.length || 0} company entry(ies)`);
          }

          verifications.push({
            id: verificationDoc.id,
            applicationId: data.applicationId,
            applicantEmail: data.applicantEmail,
            applicantName: data.applicantName,
            currentCompanyName: data.currentCompanyName,
            currentCompanyEmail: data.currentCompanyEmail || "",
            currentDesignation: data.currentDesignation || "",
            yearsOfExperience: data.yearsOfExperience || "",
            applyingToCompanyName: data.applyingToCompanyName || "",
            jobId: data.jobId || "",
            jobTitle: data.jobTitle || "",
            resumeUrl: data.resumeUrl || "",
            resumeText: data.resumeText || "",
            resumeFileName: data.resumeFileName || "",
            parsedResume: parsedResume || null, // Include parsed resume data with companies JSON (filtered)
            verified: data.verified || false,
            verifiedBy: data.verifiedBy || null,
            verifiedByEmail: data.verifiedByEmail || null,
            verifiedAt: data.verifiedAt?.toDate?.()?.toISOString() || null,
            comments: formattedComments,
            createdAt: data.createdAt?.toDate?.()?.toISOString() || data.createdAt || new Date().toISOString(),
            updatedAt: data.updatedAt?.toDate?.()?.toISOString() || data.updatedAt || null
          });
        }
      } catch (error) {
        console.error(`[CURRENT COMPANY] Error fetching verification ${verificationId}:`, error);
      }
    }

    verifications.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    const pending = verifications.filter(v => !v.verified);
    const verified = verifications.filter(v => v.verified);

    res.status(200).json({
      success: true,
      companyName: companyName.trim(),
      count: verifications.length,
      pendingCount: pending.length,
      verifiedCount: verified.length,
      verifications: verifications,
      pending: pending,
      verified: verified
    });
  } catch (error) {
    console.error("Error fetching verifications by company name:", error);
    res.status(500).json({
      error: "Failed to fetch verifications",
      message: error.message
    });
  }
});

// GET /api/current-company-verifications/:verificationId/resume - Download resume
// Returns resume text or redirects to resume URL
// IMPORTANT: This route MUST come BEFORE /:verificationId to avoid route conflicts
router.get("/:verificationId/resume", async (req, res) => {
  try {
    const { verificationId } = req.params;
    const { companyEmail, download } = req.query;

    // Validate verificationId
    if (!verificationId || verificationId === 'undefined' || verificationId === 'null') {
      return res.status(400).json({
        error: "Invalid verification ID",
        message: "Verification ID is required and cannot be undefined or null",
        received: verificationId
      });
    }

    const verificationDoc = await getDoc(doc(db, "currentCompanyVerifications", verificationId));
    
    if (!verificationDoc.exists()) {
      return res.status(404).json({
        error: "Verification not found",
        verificationId: verificationId,
        message: `No verification found with ID: ${verificationId}`
      });
    }

    const data = verificationDoc.data();

    // Optional authorization check
    if (companyEmail) {
      const userCompanyName = await getUserCompanyName(companyEmail);
      if (userCompanyName !== data.currentCompanyName) {
        return res.status(403).json({
          error: "Unauthorized",
          message: "You don't have permission to view this resume"
        });
      }
    }

    // If resume data is missing in verification, fetch from application document or Firebase Storage
    let resumeUrl = data.resumeUrl || "";
    let resumeText = data.resumeText || "";
    let resumeFileName = data.resumeFileName || "";
    let parsedResume = data.parsedResume || null;

    // First, try to fetch from application document
    if (data.applicationId) {
      try {
        console.log(`[CURRENT COMPANY] Fetching resume from application ${data.applicationId}`);
        const applicationDoc = await getDoc(doc(db, "applications", data.applicationId));
        if (applicationDoc.exists()) {
          const appData = applicationDoc.data();
          resumeUrl = resumeUrl || appData.resumeUrl || "";
          resumeText = resumeText || appData.resumeText || "";
          resumeFileName = resumeFileName || appData.resumeFileName || "";
          // Fetch parsedResume from application (contains companies JSON)
          parsedResume = parsedResume || appData.parsedResume || null;
          console.log(`[CURRENT COMPANY] Found resume data in application document${parsedResume ? `, parsedResume: ${parsedResume.companies?.length || 0} companies` : ''}`);
        }
      } catch (error) {
        console.error(`[CURRENT COMPANY] Error fetching resume from application:`, error);
      }
    }

    // Filter parsedResume to show only the current company's entry
    if (parsedResume && data.currentCompanyName) {
      parsedResume = filterParsedResumeForCompany(parsedResume, data.currentCompanyName);
      console.log(`[CURRENT COMPANY] Filtered parsedResume for company "${data.currentCompanyName}": ${parsedResume.companies?.length || 0} company entry(ies)`);
    }

    // If resumeFileName is provided but no resumeUrl/resumeText, fetch from Firebase Storage
    if (resumeFileName && !resumeUrl && !resumeText && admin) {
      try {
        console.log(`[CURRENT COMPANY] Fetching resume from Firebase Storage: ${resumeFileName}`);
        const bucket = admin.storage().bucket();
        
        // Determine search paths
        const searchPaths = resumeFileName.includes('/')
          ? [resumeFileName] // Use as-is if it's a full path
          : [
              `resumes/${resumeFileName}`,
              `resumes/${data.applicantEmail?.replace(/[^a-zA-Z0-9]/g, '_')}/${resumeFileName}`,
              resumeFileName
            ];

        for (const path of searchPaths) {
          try {
            const fileRef = bucket.file(path);
            const [exists] = await fileRef.exists();
            
            if (exists) {
              const [metadata] = await fileRef.getMetadata();
              
              // Get download URL
              try {
                resumeUrl = `https://storage.googleapis.com/${bucket.name}/${path}`;
                const testResponse = await fetch(resumeUrl, { method: 'HEAD' });
                if (!testResponse.ok) {
                  const [url] = await fileRef.getSignedUrl({
                    action: 'read',
                    expires: Date.now() + 365 * 24 * 60 * 60 * 1000 // 1 year
                  });
                  resumeUrl = url;
                }
              } catch (urlError) {
                const [url] = await fileRef.getSignedUrl({
                  action: 'read',
                  expires: Date.now() + 365 * 24 * 60 * 60 * 1000 // 1 year
                });
                resumeUrl = url;
              }
              
              // Try to fetch text content if it's a text file
              try {
                const [buffer] = await fileRef.download();
                const contentType = metadata.contentType || '';
                if (contentType.includes('text/') || contentType.includes('application/json')) {
                  resumeText = buffer.toString('utf-8');
                }
              } catch (fetchError) {
                console.warn(`[CURRENT COMPANY] Could not fetch text content:`, fetchError.message);
              }
              
              console.log(`[CURRENT COMPANY] Found resume in Firebase Storage at: ${path}`);
              break;
            }
          } catch (error) {
            continue;
          }
        }

        if (!resumeUrl) {
          console.warn(`[CURRENT COMPANY] Could not find resume file in Firebase Storage: ${resumeFileName}`);
        }
      } catch (error) {
        console.error(`[CURRENT COMPANY] Error fetching resume from Firebase Storage:`, error.message);
      }
    }

    // If download=true, return as downloadable file
    if (download === "true") {
      if (resumeUrl) {
        // Redirect to resume URL
        return res.redirect(resumeUrl);
      } else if (resumeText) {
        // Return resume text as downloadable file
        const fileName = resumeFileName || `resume_${verificationId}.txt`;
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        return res.send(resumeText);
      } else {
        return res.status(404).json({
          error: "Resume not found",
          message: "Resume data is not available in verification or application document",
          verificationId: verificationId,
          applicationId: data.applicationId || null
        });
      }
    }

    // Otherwise return resume data as JSON
    res.status(200).json({
      success: true,
      resumeUrl: resumeUrl || null,
      resumeText: resumeText || null,
      resumeFileName: resumeFileName || null,
      parsedResume: parsedResume || null, // Include parsed resume data with companies JSON
      downloadUrl: `/api/current-company-verifications/${verificationId}/resume?download=true&companyEmail=${companyEmail || ''}`
    });
  } catch (error) {
    console.error("Error fetching resume:", error);
    res.status(500).json({
      error: "Failed to fetch resume",
      message: error.message
    });
  }
});

// GET /api/current-company-verifications/:verificationId - Get a specific verification
router.get("/:verificationId", async (req, res) => {
  try {
    const { verificationId } = req.params;
    const { companyEmail } = req.query;

    // Validate verificationId
    if (!verificationId || verificationId === 'undefined' || verificationId === 'null') {
      return res.status(400).json({
        error: "Invalid verification ID",
        message: "Verification ID is required and cannot be undefined or null",
        received: verificationId
      });
    }

    const verificationDoc = await getDoc(doc(db, "currentCompanyVerifications", verificationId));
    
    if (!verificationDoc.exists()) {
      return res.status(404).json({
        error: "Verification not found",
        verificationId: verificationId
      });
    }

    const data = verificationDoc.data();

    // Optional authorization check
    if (companyEmail) {
      const userCompanyName = await getUserCompanyName(companyEmail);
      if (userCompanyName !== data.currentCompanyName) {
        return res.status(403).json({
          error: "Unauthorized",
          message: "You don't have permission to view this verification"
        });
      }
    }

    // Fetch parsedResume from application document if available
    let parsedResume = data.parsedResume || null;
    if (!parsedResume && data.applicationId) {
      try {
        const applicationDoc = await getDoc(doc(db, "applications", data.applicationId));
        if (applicationDoc.exists()) {
          const appData = applicationDoc.data();
          parsedResume = appData.parsedResume || null;
          if (parsedResume) {
            console.log(`[CURRENT COMPANY] Fetched parsedResume from application: ${parsedResume.companies?.length || 0} companies`);
          }
        }
      } catch (error) {
        console.warn(`[CURRENT COMPANY] Could not fetch parsedResume from application:`, error.message);
      }
    }

    // Filter parsedResume to show only the current company's entry
    if (parsedResume && data.currentCompanyName) {
      parsedResume = filterParsedResumeForCompany(parsedResume, data.currentCompanyName);
      console.log(`[CURRENT COMPANY] Filtered parsedResume for company "${data.currentCompanyName}": ${parsedResume.companies?.length || 0} company entry(ies)`);
    }

    const formattedComments = (data.comments || []).map(comment => ({
      ...comment,
      createdAt: comment.createdAt?.toDate?.()?.toISOString() || comment.createdAt || new Date().toISOString(),
      updatedAt: comment.updatedAt?.toDate?.()?.toISOString() || comment.updatedAt || null
    }));

    res.status(200).json({
      success: true,
      verification: {
        id: verificationDoc.id,
        applicationId: data.applicationId,
        applicantEmail: data.applicantEmail,
        applicantName: data.applicantName,
        currentCompanyName: data.currentCompanyName,
        currentCompanyEmail: data.currentCompanyEmail || "",
        currentDesignation: data.currentDesignation || "",
        yearsOfExperience: data.yearsOfExperience || "",
        applyingToCompanyName: data.applyingToCompanyName || "",
        jobId: data.jobId || "",
        jobTitle: data.jobTitle || "",
        resumeUrl: data.resumeUrl || "",
        resumeText: data.resumeText || "",
        resumeFileName: data.resumeFileName || "",
        parsedResume: parsedResume || null, // Include filtered parsed resume data (only relevant company)
        verified: data.verified || false,
        verifiedBy: data.verifiedBy || null,
        verifiedByEmail: data.verifiedByEmail || null,
        verifiedAt: data.verifiedAt?.toDate?.()?.toISOString() || null,
        comments: formattedComments,
        createdAt: data.createdAt?.toDate?.()?.toISOString() || data.createdAt || new Date().toISOString(),
        updatedAt: data.updatedAt?.toDate?.()?.toISOString() || data.updatedAt || null
      }
    });
  } catch (error) {
    console.error("Error fetching verification:", error);
    res.status(500).json({
      error: "Failed to fetch verification",
      message: error.message
    });
  }
});

// POST /api/current-company-verifications/:verificationId/verify - Verify/approve applicant
router.post("/:verificationId/verify", async (req, res) => {
  try {
    const { verificationId } = req.params;
    const { verifiedByEmail, verifiedBy, verified } = req.body; // verified can be true/false

    if (!verifiedByEmail) {
      return res.status(400).json({
        error: "verifiedByEmail is required"
      });
    }

    const verificationDoc = await getDoc(doc(db, "currentCompanyVerifications", verificationId));
    
    if (!verificationDoc.exists()) {
      return res.status(404).json({
        error: "Verification not found"
      });
    }

    const verificationData = verificationDoc.data();

    // Authorization: Check if verifiedByEmail matches the company
    const userCompanyName = await getUserCompanyName(verifiedByEmail);
    if (userCompanyName !== verificationData.currentCompanyName) {
      return res.status(403).json({
        error: "Unauthorized",
        message: "You can only verify applicants from your own company"
      });
    }

    const isVerified = verified !== undefined ? verified : true;

    await updateDoc(doc(db, "currentCompanyVerifications", verificationId), {
      verified: isVerified,
      verifiedBy: verifiedBy || null,
      verifiedByEmail: verifiedByEmail.toLowerCase().trim(),
      verifiedAt: isVerified ? Timestamp.now() : null,
      updatedAt: Timestamp.now()
    });

    res.status(200).json({
      success: true,
      message: isVerified ? "Applicant verified successfully" : "Verification removed",
      verificationId: verificationId,
      verified: isVerified
    });
  } catch (error) {
    console.error("Error verifying applicant:", error);
    res.status(500).json({
      error: "Failed to verify applicant",
      message: error.message
    });
  }
});

// PUT /api/current-company-verifications/:verificationId/parsed-resume - Update parsed resume data
router.put("/:verificationId/parsed-resume", async (req, res) => {
  try {
    const { verificationId } = req.params;
    const { parsedResume, companyEmail } = req.body;

    // Validate verificationId
    if (!verificationId || verificationId === 'undefined' || verificationId === 'null') {
      return res.status(400).json({
        error: "Invalid verification ID",
        message: "Verification ID is required"
      });
    }

    // Validate parsedResume
    if (!parsedResume) {
      return res.status(400).json({
        error: "Missing parsedResume",
        message: "parsedResume is required in request body"
      });
    }

    // Validate parsedResume structure
    if (!parsedResume.companies || !Array.isArray(parsedResume.companies)) {
      return res.status(400).json({
        error: "Invalid parsedResume format",
        message: "parsedResume.companies must be an array"
      });
    }

    // Get verification document
    const verificationDoc = await getDoc(doc(db, "currentCompanyVerifications", verificationId));
    
    if (!verificationDoc.exists()) {
      return res.status(404).json({
        error: "Verification not found",
        verificationId: verificationId
      });
    }

    const verificationData = verificationDoc.data();

    // Optional authorization check
    if (companyEmail) {
      const userCompanyName = await getUserCompanyName(companyEmail);
      if (userCompanyName !== verificationData.currentCompanyName) {
        return res.status(403).json({
          error: "Unauthorized",
          message: "You don't have permission to update this verification"
        });
      }
    }

    // Validate and structure parsedResume data
    const structuredParsedResume = {
      companies: parsedResume.companies.map((company) => ({
        company: company.company || "Unknown Company",
        position: company.position || "Not specified",
        details: Array.isArray(company.details) ? company.details : [],
        duration: company.duration || "Not specified"
      })),
      skills: Array.isArray(parsedResume.skills) ? parsedResume.skills : [],
      education: parsedResume.education || "",
      rawResume: parsedResume.rawResume || verificationData.resumeText || "",
      parsedAt: parsedResume.parsedAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    // Update verification document
    await updateDoc(doc(db, "currentCompanyVerifications", verificationId), {
      parsedResume: structuredParsedResume,
      updatedAt: Timestamp.now()
    });

    // Optionally update application document if applicationId exists
    if (verificationData.applicationId) {
      try {
        await updateDoc(doc(db, "applications", verificationData.applicationId), {
          parsedResume: structuredParsedResume,
          updatedAt: Timestamp.now()
        });
        console.log(`[CURRENT COMPANY] Updated parsedResume in application ${verificationData.applicationId}`);
      } catch (error) {
        console.warn(`[CURRENT COMPANY] Could not update parsedResume in application:`, error.message);
        // Don't fail the request if application update fails
      }
    }

    console.log(`[CURRENT COMPANY] Updated parsedResume for verification ${verificationId}`);

    res.status(200).json({
      success: true,
      message: "Parsed resume updated successfully",
      verificationId: verificationId,
      parsedResume: structuredParsedResume
    });
  } catch (error) {
    console.error("Error updating parsed resume:", error);
    res.status(500).json({
      error: "Failed to update parsed resume",
      message: error.message
    });
  }
});

// POST /api/current-company-verifications/:verificationId/comments - Add a comment
router.post("/:verificationId/comments", async (req, res) => {
  try {
    const { verificationId } = req.params;
    const { commenterEmail, commenterName, comment } = req.body;

    if (!commenterEmail || !comment) {
      return res.status(400).json({
        error: "commenterEmail and comment are required"
      });
    }

    const verificationDoc = await getDoc(doc(db, "currentCompanyVerifications", verificationId));
    
    if (!verificationDoc.exists()) {
      return res.status(404).json({
        error: "Verification not found"
      });
    }

    const verificationData = verificationDoc.data();

    // Authorization: Check if commenterEmail matches the company
    const userCompanyName = await getUserCompanyName(commenterEmail);
    if (userCompanyName !== verificationData.currentCompanyName) {
      return res.status(403).json({
        error: "Unauthorized",
        message: "You can only comment on applicants from your own company"
      });
    }

    const newComment = {
      commenterEmail: commenterEmail.toLowerCase().trim(),
      commenterName: commenterName || "",
      comment: comment.trim(),
      createdAt: Timestamp.now()
    };

    await updateDoc(doc(db, "currentCompanyVerifications", verificationId), {
      comments: arrayUnion(newComment),
      updatedAt: Timestamp.now()
    });

    const formattedComment = {
      ...newComment,
      createdAt: newComment.createdAt.toDate().toISOString()
    };

    res.status(201).json({
      success: true,
      message: "Comment added successfully",
      verificationId: verificationId,
      comment: formattedComment
    });
  } catch (error) {
    console.error("Error adding comment:", error);
    res.status(500).json({
      error: "Failed to add comment",
      message: error.message
    });
  }
});

export default router;
