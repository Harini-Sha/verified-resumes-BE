import express from "express";
import { db } from "../config/firebase.js";
import { collection, addDoc, getDocs, query, where, Timestamp, getDoc, doc, updateDoc, arrayUnion, deleteDoc } from "firebase/firestore";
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

// POST /api/previous-company-verifications - Create a verification request
// This links an applicant's previous work experience to a verification request
router.post("/", async (req, res) => {
  try {
    const {
      applicantEmail,
      applicantName,
      previousCompanyName,
      previousCompanyEmail,
      position,
      duration,
      applicationId, // Link to the current job application
      currentCompanyName, // Company they're applying to
      resumeUrl,
      resumeText
    } = req.body;

    // Validate required fields (previousCompanyEmail can be optional if not available)
    if (!applicantEmail || !previousCompanyName || !applicationId) {
      return res.status(400).json({
        error: "Missing required fields",
        required: ["applicantEmail", "previousCompanyName", "applicationId"]
      });
    }

    // Check if verification already exists
    const existingQuery = query(
      collection(db, "previousCompanyVerifications"),
      where("applicantEmail", "==", applicantEmail.toLowerCase().trim()),
      where("previousCompanyName", "==", previousCompanyName.trim()),
      where("applicationId", "==", applicationId)
    );
    const existingSnapshot = await getDocs(existingQuery);

    if (!existingSnapshot.empty) {
      return res.status(409).json({
        error: "Verification request already exists for this applicant and previous company",
        verificationId: existingSnapshot.docs[0].id
      });
    }

    // Create verification document
    const verificationData = {
      applicantEmail: applicantEmail.toLowerCase().trim(),
      applicantName: applicantName || "",
      previousCompanyName: previousCompanyName.trim(),
      previousCompanyEmail: previousCompanyEmail ? previousCompanyEmail.toLowerCase().trim() : "", // Optional
      position: position || "",
      duration: duration || "",
      applicationId: applicationId,
      currentCompanyName: currentCompanyName || "",
      resumeUrl: resumeUrl || "",
      resumeText: resumeText || "",
      verified: false,
      verifiedBy: null,
      verifiedByEmail: null,
      verifiedAt: null,
      comments: [],
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    };

    // Add to Firestore
    const docRef = await addDoc(collection(db, "previousCompanyVerifications"), verificationData);

    // Also create/update mapping in separate collection for easier querying
    const mappingData = {
      applicantEmail: applicantEmail.toLowerCase().trim(),
      applicantName: applicantName || "",
      previousCompanyName: previousCompanyName.trim(),
      previousCompanyEmail: previousCompanyEmail.toLowerCase().trim(),
      currentCompanyName: currentCompanyName || "",
      applicationId: applicationId,
      verificationId: docRef.id, // Link to the verification document
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    };

    // Check if mapping already exists (same applicant, previous company, current company)
    const mappingQuery = query(
      collection(db, "applicantCompanyMappings"),
      where("applicantEmail", "==", applicantEmail.toLowerCase().trim()),
      where("previousCompanyName", "==", previousCompanyName.trim()),
      where("currentCompanyName", "==", currentCompanyName || "")
    );
    const existingMappingSnapshot = await getDocs(mappingQuery);

    if (existingMappingSnapshot.empty) {
      // Create new mapping
      await addDoc(collection(db, "applicantCompanyMappings"), mappingData);
      console.log(`[MAPPING] Created new mapping for applicant: ${applicantEmail}, previous: ${previousCompanyName}, current: ${currentCompanyName}`);
    } else {
      // Update existing mapping with new verification ID
      const existingMappingDoc = existingMappingSnapshot.docs[0];
      await updateDoc(existingMappingDoc.ref, {
        verificationId: docRef.id,
        applicationId: applicationId,
        updatedAt: Timestamp.now()
      });
      console.log(`[MAPPING] Updated existing mapping: ${existingMappingDoc.id}`);
    }

    res.status(201).json({
      success: true,
      message: "Verification request created successfully",
      verificationId: docRef.id,
      verification: {
        id: docRef.id,
        ...verificationData,
        createdAt: verificationData.createdAt.toDate().toISOString()
      }
    });
  } catch (error) {
    console.error("Error creating verification request:", error);
    res.status(500).json({
      error: "Failed to create verification request",
      message: error.message
    });
  }
});

// GET /api/previous-company-verifications/application/:applicationId - Get all verifications for an application
router.get("/application/:applicationId", async (req, res) => {
  try {
    const { applicationId } = req.params;

    const verificationsQuery = query(
      collection(db, "previousCompanyVerifications"),
      where("applicationId", "==", applicationId)
    );
    const querySnapshot = await getDocs(verificationsQuery);

    const verifications = [];
    querySnapshot.forEach((doc) => {
      const data = doc.data();
      const formattedComments = (data.comments || []).map(comment => ({
        ...comment,
        createdAt: comment.createdAt?.toDate?.()?.toISOString() || comment.createdAt || new Date().toISOString(),
        updatedAt: comment.updatedAt?.toDate?.()?.toISOString() || comment.updatedAt || null
      }));

      verifications.push({
        id: doc.id,
        applicantEmail: data.applicantEmail,
        applicantName: data.applicantName,
        previousCompanyName: data.previousCompanyName,
        previousCompanyEmail: data.previousCompanyEmail,
        position: data.position || "",
        duration: data.duration || "",
        applicationId: data.applicationId,
        currentCompanyName: data.currentCompanyName || "",
        resumeUrl: data.resumeUrl || "",
        resumeText: data.resumeText || "",
        verified: data.verified || false,
        verifiedBy: data.verifiedBy || null,
        verifiedByEmail: data.verifiedByEmail || null,
        verifiedAt: data.verifiedAt?.toDate?.()?.toISOString() || null,
        comments: formattedComments,
        createdAt: data.createdAt?.toDate?.()?.toISOString() || data.createdAt || new Date().toISOString(),
        updatedAt: data.updatedAt?.toDate?.()?.toISOString() || data.updatedAt || null
      });
    });

    res.status(200).json({
      success: true,
      applicationId: applicationId,
      count: verifications.length,
      verifications: verifications
    });
  } catch (error) {
    console.error("Error fetching verifications:", error);
    res.status(500).json({
      error: "Failed to fetch verifications",
      message: error.message
    });
  }
});

// GET /api/previous-company-verifications/previous-company/:companyEmail - Get all verification requests for a previous company
// This is the main endpoint for the previous company's separate UI
// Uses the applicantCompanyMappings collection for easier querying
// Supports filtering by email OR companyName (via query param)
// If no companyName provided, tries to get companyName from user registration
router.get("/previous-company/:companyEmail", async (req, res) => {
  try {
    const { companyEmail } = req.params;
    const { status, companyName } = req.query; // Optional filter: 'pending', 'verified', 'all', and companyName

    let companyNameToUse = companyName;
    let filterUsed = "email";
    
    // If companyName not provided, try to get it from user registration
    if (!companyNameToUse) {
      console.log(`[PREVIOUS COMPANY] Company name not provided, fetching from user registration for: ${companyEmail}`);
      const userCompanyName = await getUserCompanyName(companyEmail);
      if (userCompanyName) {
        companyNameToUse = userCompanyName;
        console.log(`[PREVIOUS COMPANY] Found company name from registration: ${userCompanyName}`);
      } else {
        console.log(`[PREVIOUS COMPANY] No company name found for email: ${companyEmail}`);
      }
    }
    
    // Query the mapping collection first to find all applicants for this previous company
    let mappingsQuery;
    if (companyNameToUse) {
      console.log(`[PREVIOUS COMPANY] Querying mappings by companyName: ${companyNameToUse}`);
      mappingsQuery = query(
        collection(db, "applicantCompanyMappings"),
        where("previousCompanyName", "==", companyNameToUse.trim())
      );
      filterUsed = "companyName";
    } else {
      console.log(`[PREVIOUS COMPANY] Querying mappings by email: ${companyEmail}`);
      mappingsQuery = query(
        collection(db, "applicantCompanyMappings"),
        where("previousCompanyEmail", "==", companyEmail.toLowerCase().trim())
      );
      filterUsed = "email";
    }
    
    const mappingsSnapshot = await getDocs(mappingsQuery);
    console.log(`[PREVIOUS COMPANY] Found ${mappingsSnapshot.size} mapping(s) using filter: ${filterUsed}`);

    // Now fetch the actual verification documents using the verificationIds from mappings
    const verificationIds = [];
    const mappings = [];
    mappingsSnapshot.forEach((doc) => {
      const mappingData = doc.data();
      verificationIds.push(mappingData.verificationId);
      mappings.push({
        mappingId: doc.id,
        ...mappingData,
        createdAt: mappingData.createdAt?.toDate?.()?.toISOString() || null,
        updatedAt: mappingData.updatedAt?.toDate?.()?.toISOString() || null
      });
    });

    // Fetch verification documents
    const verifications = [];
    for (const verificationId of verificationIds) {
      if (!verificationId) continue; // Skip if no verificationId
      
      try {
        const verificationDoc = await getDoc(doc(db, "previousCompanyVerifications", verificationId));
        if (verificationDoc.exists()) {
          const data = verificationDoc.data();
          
          // Filter by status if provided
          if (status && status !== 'all') {
            const isVerified = data.verified || false;
            if (status === 'verified' && !isVerified) continue; // Skip if filtering for verified but this is not verified
            if (status === 'pending' && isVerified) continue; // Skip if filtering for pending but this is verified
          }

          const formattedComments = (data.comments || []).map(comment => ({
            ...comment,
            createdAt: comment.createdAt?.toDate?.()?.toISOString() || comment.createdAt || new Date().toISOString(),
            updatedAt: comment.updatedAt?.toDate?.()?.toISOString() || comment.updatedAt || null
          }));

          verifications.push({
            id: verificationDoc.id,
            applicantEmail: data.applicantEmail,
            applicantName: data.applicantName,
            previousCompanyName: data.previousCompanyName,
            previousCompanyEmail: data.previousCompanyEmail,
            position: data.position || "",
            duration: data.duration || "",
            applicationId: data.applicationId,
            currentCompanyName: data.currentCompanyName || "",
            resumeUrl: data.resumeUrl || "",
            resumeText: data.resumeText || "", // Include resume text for PDF generation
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
        console.error(`[PREVIOUS COMPANY] Error fetching verification ${verificationId}:`, error);
      }
    }

    console.log(`[PREVIOUS COMPANY] Found ${verifications.length} verification(s) from ${mappingsSnapshot.size} mapping(s)`);

    // Sort by created date (newest first)
    verifications.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    // Separate into pending and verified for easier frontend handling
    const pending = verifications.filter(v => !v.verified);
    const verified = verifications.filter(v => v.verified);

    // Determine company identifier for response
    const finalCompanyName = verifications.length > 0 
      ? verifications[0].previousCompanyName 
      : (companyNameToUse || null);

    console.log(`[PREVIOUS COMPANY] Returning ${verifications.length} verification(s) (${pending.length} pending, ${verified.length} verified)`);
    console.log(`[PREVIOUS COMPANY] Company name: ${finalCompanyName || 'null'}`);

    // If no verifications found, provide helpful message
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
        message: `No verification requests found for ${filterUsed === 'companyName' ? `company "${finalCompanyName || 'unknown'}"` : `email "${companyEmail}"`}. Make sure verification requests have been created with matching ${filterUsed === 'companyName' ? 'companyName' : 'email'}.`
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
      // Also provide separated arrays for convenience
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

// GET /api/previous-company-verifications/by-company-name/:companyName - Alternative endpoint to get by company name
// Uses the applicantCompanyMappings collection for easier querying
router.get("/by-company-name/:companyName", async (req, res) => {
  try {
    const { companyName } = req.params;
    const { status } = req.query; // Optional filter: 'pending', 'verified', 'all'

    console.log(`[PREVIOUS COMPANY] Fetching verifications for company: ${companyName}`);

    // Query the mapping collection first
    const mappingsQuery = query(
      collection(db, "applicantCompanyMappings"),
      where("previousCompanyName", "==", companyName.trim())
    );
    const mappingsSnapshot = await getDocs(mappingsQuery);
    console.log(`[PREVIOUS COMPANY] Found ${mappingsSnapshot.size} mapping(s) for ${companyName}`);

    // Collect verification IDs from mappings
    const verificationIds = [];
    mappingsSnapshot.forEach((doc) => {
      const mappingData = doc.data();
      if (mappingData.verificationId) {
        verificationIds.push(mappingData.verificationId);
      }
    });

    // Fetch verification documents
    const verifications = [];
    for (const verificationId of verificationIds) {
      try {
        const verificationDoc = await getDoc(doc(db, "previousCompanyVerifications", verificationId));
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

          // Filter parsedResume to show only the previous company's entry
          if (parsedResume && data.previousCompanyName) {
            parsedResume = filterParsedResumeForCompany(parsedResume, data.previousCompanyName);
          }

          verifications.push({
            id: verificationDoc.id,
            applicantEmail: data.applicantEmail,
            applicantName: data.applicantName,
            previousCompanyName: data.previousCompanyName,
            previousCompanyEmail: data.previousCompanyEmail,
            position: data.position || "",
            duration: data.duration || "",
            applicationId: data.applicationId,
            currentCompanyName: data.currentCompanyName || "",
            resumeUrl: data.resumeUrl || "",
            resumeText: data.resumeText || "",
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
        console.error(`[PREVIOUS COMPANY] Error fetching verification ${verificationId}:`, error);
      }
    }

    console.log(`[PREVIOUS COMPANY] Found ${verifications.length} verification(s) for ${companyName}`);

    // Sort by created date (newest first)
    verifications.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    // Separate into pending and verified
    const pending = verifications.filter(v => !v.verified);
    const verified = verifications.filter(v => v.verified);

    console.log(`[PREVIOUS COMPANY] Returning ${verifications.length} verification(s) for ${companyName} (${pending.length} pending, ${verified.length} verified)`);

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

// GET /api/previous-company-verifications/:verificationId/resume - Download/view resume
// Returns resume text or redirects to resume URL
// IMPORTANT: This route must come BEFORE /:verificationId to avoid route conflicts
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

    const verificationDoc = await getDoc(doc(db, "previousCompanyVerifications", verificationId));
    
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
      if (userCompanyName !== data.previousCompanyName) {
        return res.status(403).json({
          error: "Unauthorized",
          message: "You don't have permission to view this resume"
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
            console.log(`[PREVIOUS COMPANY] Fetched parsedResume from application: ${parsedResume.companies?.length || 0} companies`);
          }
        }
      } catch (error) {
        console.warn(`[PREVIOUS COMPANY] Could not fetch parsedResume from application:`, error.message);
      }
    }

    // Filter parsedResume to show only the previous company's entry
    if (parsedResume && data.previousCompanyName) {
      parsedResume = filterParsedResumeForCompany(parsedResume, data.previousCompanyName);
      console.log(`[PREVIOUS COMPANY] Filtered parsedResume for company "${data.previousCompanyName}": ${parsedResume.companies?.length || 0} company entry(ies)`);
    }

    // If download=true, return as downloadable file
    if (download === "true") {
      if (data.resumeUrl) {
        // Redirect to resume URL
        return res.redirect(data.resumeUrl);
      } else if (data.resumeText) {
        // Return resume text as downloadable file
        const fileName = `resume_${verificationId}.txt`;
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        return res.send(data.resumeText);
      } else {
        return res.status(404).json({
          error: "Resume not found"
        });
      }
    }

    // Otherwise return resume data as JSON
    res.status(200).json({
      success: true,
      resumeUrl: data.resumeUrl || null,
      resumeText: data.resumeText || null,
      parsedResume: parsedResume || null, // Include parsed resume data with companies JSON
      downloadUrl: `/api/previous-company-verifications/${verificationId}/resume?download=true&companyEmail=${companyEmail || ''}`
    });
  } catch (error) {
    console.error("Error fetching resume:", error);
    res.status(500).json({
      error: "Failed to fetch resume",
      message: error.message
    });
  }
});

// GET /api/previous-company-verifications/:verificationId - Get a specific verification
// Can be accessed by previous company (for their UI) or current company (for application view)
router.get("/:verificationId", async (req, res) => {
  try {
    const { verificationId } = req.params;
    const { companyEmail } = req.query; // Optional: verify authorization

    const verificationDoc = await getDoc(doc(db, "previousCompanyVerifications", verificationId));
    
    if (!verificationDoc.exists()) {
      return res.status(404).json({
        error: "Verification not found"
      });
    }

    const data = verificationDoc.data();

    // If companyEmail provided, verify authorization (optional check)
    if (companyEmail) {
      if (data.previousCompanyEmail.toLowerCase() !== companyEmail.toLowerCase() && 
          data.currentCompanyName.toLowerCase() !== companyEmail.toLowerCase()) {
        // Allow access if email matches either previous or current company
        // For now, we'll allow access but you can make this stricter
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
            console.log(`[PREVIOUS COMPANY] Fetched parsedResume from application: ${parsedResume.companies?.length || 0} companies`);
          }
        }
      } catch (error) {
        console.warn(`[PREVIOUS COMPANY] Could not fetch parsedResume from application:`, error.message);
      }
    }

    // Filter parsedResume to show only the previous company's entry
    if (parsedResume && data.previousCompanyName) {
      parsedResume = filterParsedResumeForCompany(parsedResume, data.previousCompanyName);
      console.log(`[PREVIOUS COMPANY] Filtered parsedResume for company "${data.previousCompanyName}": ${parsedResume.companies?.length || 0} company entry(ies)`);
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
        applicantEmail: data.applicantEmail,
        applicantName: data.applicantName,
        previousCompanyName: data.previousCompanyName,
        previousCompanyEmail: data.previousCompanyEmail,
        position: data.position || "",
        duration: data.duration || "",
        applicationId: data.applicationId,
        currentCompanyName: data.currentCompanyName || "",
        resumeUrl: data.resumeUrl || "",
        resumeText: data.resumeText || "", // Include resume text for PDF generation
        parsedResume: parsedResume || null, // Include parsed resume data with companies JSON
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

// POST /api/previous-company-verifications/:verificationId/verify - Verify applicant's previous work experience
// This is the main action endpoint for the previous company's UI
router.post("/:verificationId/verify", async (req, res) => {
  try {
    const { verificationId } = req.params;
    const { verifiedBy, verifiedByEmail, comment, verified } = req.body;

    if (!verifiedBy || !verifiedByEmail) {
      return res.status(400).json({
        error: "Missing required fields",
        required: ["verifiedBy", "verifiedByEmail"]
      });
    }

    // Get the verification
    const verificationDoc = await getDoc(doc(db, "previousCompanyVerifications", verificationId));
    
    if (!verificationDoc.exists()) {
      return res.status(404).json({
        error: "Verification not found"
      });
    }

    const verificationData = verificationDoc.data();

    // STRICT AUTHORIZATION: Only the previous company can verify
    if (verificationData.previousCompanyEmail.toLowerCase() !== verifiedByEmail.toLowerCase()) {
      return res.status(403).json({
        error: "Unauthorized: You can only verify applicants who worked at your company",
        message: `This verification belongs to ${verificationData.previousCompanyEmail}, but you are ${verifiedByEmail}`
      });
    }

    // Check if already verified
    if (verificationData.verified && verified !== false) {
      return res.status(409).json({
        error: "This verification has already been completed",
        verified: true,
        verifiedBy: verificationData.verifiedBy,
        verifiedAt: verificationData.verifiedAt?.toDate?.()?.toISOString() || null
      });
    }

    // Update verification status (allow setting verified to false to unverify)
    const verificationStatus = verified !== undefined ? verified : true;
    
    const updateData = {
      verified: verificationStatus,
      verifiedBy: verificationStatus ? verifiedBy : null,
      verifiedByEmail: verificationStatus ? verifiedByEmail.toLowerCase().trim() : null,
      verifiedAt: verificationStatus ? Timestamp.now() : null,
      updatedAt: Timestamp.now()
    };

    // Add comment if provided
    if (comment && comment.trim()) {
      const newComment = {
        id: Date.now().toString(),
        comment: comment.trim(),
        commenterName: verifiedBy,
        commenterEmail: verifiedByEmail.toLowerCase().trim(),
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now()
      };
      updateData.comments = arrayUnion(newComment);
    }

    await updateDoc(doc(db, "previousCompanyVerifications", verificationId), updateData);

    // Get updated verification data
    const updatedDoc = await getDoc(doc(db, "previousCompanyVerifications", verificationId));
    const updatedData = updatedDoc.data();
    const formattedComments = (updatedData.comments || []).map(comment => ({
      ...comment,
      createdAt: comment.createdAt?.toDate?.()?.toISOString() || comment.createdAt || new Date().toISOString(),
      updatedAt: comment.updatedAt?.toDate?.()?.toISOString() || comment.updatedAt || null
    }));

    res.status(200).json({
      success: true,
      message: verificationStatus 
        ? "Verification completed successfully" 
        : "Verification status updated",
      verificationId: verificationId,
      verification: {
        id: verificationId,
        verified: verificationStatus,
        verifiedBy: updatedData.verifiedBy,
        verifiedByEmail: updatedData.verifiedByEmail,
        verifiedAt: updatedData.verifiedAt?.toDate?.()?.toISOString() || null,
        comments: formattedComments,
        updatedAt: updatedData.updatedAt?.toDate?.()?.toISOString() || updatedData.updatedAt || null
      }
    });
  } catch (error) {
    console.error("Error verifying applicant:", error);
    res.status(500).json({
      error: "Failed to verify applicant",
      message: error.message
    });
  }
});

// PUT /api/previous-company-verifications/:verificationId/parsed-resume - Update parsed resume data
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
    const verificationDoc = await getDoc(doc(db, "previousCompanyVerifications", verificationId));
    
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
      // Allow if email matches previous company or current company
      if (userCompanyName !== verificationData.previousCompanyName && 
          userCompanyName !== verificationData.currentCompanyName) {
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
    await updateDoc(doc(db, "previousCompanyVerifications", verificationId), {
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
        console.log(`[PREVIOUS COMPANY] Updated parsedResume in application ${verificationData.applicationId}`);
      } catch (error) {
        console.warn(`[PREVIOUS COMPANY] Could not update parsedResume in application:`, error.message);
        // Don't fail the request if application update fails
      }
    }

    console.log(`[PREVIOUS COMPANY] Updated parsedResume for verification ${verificationId}`);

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

// POST /api/previous-company-verifications/:verificationId/comments - Add comment to verification
router.post("/:verificationId/comments", async (req, res) => {
  try {
    const { verificationId } = req.params;
    const { comment, commenterName, commenterEmail } = req.body;

    if (!comment || !commenterName || !commenterEmail) {
      return res.status(400).json({
        error: "Missing required fields",
        required: ["comment", "commenterName", "commenterEmail"]
      });
    }

    // Get the verification
    const verificationDoc = await getDoc(doc(db, "previousCompanyVerifications", verificationId));
    
    if (!verificationDoc.exists()) {
      return res.status(404).json({
        error: "Verification not found"
      });
    }

    const verificationData = verificationDoc.data();

    // Verify that the email matches the previous company email
    if (verificationData.previousCompanyEmail.toLowerCase() !== commenterEmail.toLowerCase()) {
      return res.status(403).json({
        error: "Unauthorized: You can only add comments to verifications for your company"
      });
    }

    // Create comment object
    const newComment = {
      id: Date.now().toString(),
      comment: comment.trim(),
      commenterName: commenterName.trim(),
      commenterEmail: commenterEmail.toLowerCase().trim(),
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    };

    // Add comment to verification
    await updateDoc(doc(db, "previousCompanyVerifications", verificationId), {
      comments: arrayUnion(newComment),
      updatedAt: Timestamp.now()
    });

    // Format comment for response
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

// POST /api/previous-company-verifications/:verificationId/send-email - Send verification email to previous company
router.post("/:verificationId/send-email", async (req, res) => {
  try {
    const { verificationId } = req.params;
    const { senderEmail, senderName } = req.body; // Current company sending the request

    // Get the verification
    const verificationDoc = await getDoc(doc(db, "previousCompanyVerifications", verificationId));
    
    if (!verificationDoc.exists()) {
      return res.status(404).json({
        error: "Verification not found"
      });
    }

    const verificationData = verificationDoc.data();

    // Prepare email content with better formatting
    const verificationLink = `${process.env.FRONTEND_URL || "http://localhost:3000"}/previous-company/verify/${verificationId}`;
    
    const emailSubject = `Work Experience Verification Request: ${verificationData.applicantName}`;
    const emailHtml = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Work Experience Verification Request</title>
      </head>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
          <h1 style="color: white; margin: 0;">Verified Resumes</h1>
        </div>
        
        <div style="background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px;">
          <h2 style="color: #333; margin-top: 0;">Work Experience Verification Request</h2>
          
          <p>Hello ${verificationData.previousCompanyName} Team,</p>
          
          <p>We are requesting verification of work experience for a former employee:</p>
          
          <div style="background: white; padding: 20px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #667eea;">
            <p><strong>Applicant Name:</strong> ${verificationData.applicantName}</p>
            <p><strong>Email:</strong> ${verificationData.applicantEmail}</p>
            <p><strong>Position:</strong> ${verificationData.position || "Not specified"}</p>
            <p><strong>Duration:</strong> ${verificationData.duration || "Not specified"}</p>
            <p><strong>Requesting Company:</strong> ${verificationData.currentCompanyName || senderName || "Not specified"}</p>
          </div>
          
          <p>Please click the button below to review and verify this applicant's work experience:</p>
          
          <div style="text-align: center; margin: 30px 0;">
            <a href="${verificationLink}" style="background-color: #4CAF50; color: white; padding: 15px 30px; text-decoration: none; border-radius: 5px; display: inline-block; font-weight: bold;">Review & Verify Applicant</a>
          </div>
          
          <p style="font-size: 14px; color: #666;">Or copy and paste this link into your browser:</p>
          <p style="font-size: 12px; color: #999; word-break: break-all;">${verificationLink}</p>
          
          <hr style="border: none; border-top: 1px solid #ddd; margin: 30px 0;">
          
          <p style="color: #666; font-size: 12px;">
            This is an automated verification request from Verified Resumes platform.
            <br>If you have any questions, please contact ${senderEmail || "the requesting company"}.
          </p>
        </div>
      </body>
      </html>
    `;

    // Send email
    try {
      await sendEmail(
        verificationData.previousCompanyEmail,
        emailSubject,
        emailHtml
      );

      res.status(200).json({
        success: true,
        message: "Verification email sent successfully",
        verificationId: verificationId,
        sentTo: verificationData.previousCompanyEmail,
        verificationLink: verificationLink
      });
    } catch (emailError) {
      console.error("Error sending email:", emailError);
      // Still return success with the link, email sending is optional
      res.status(200).json({
        success: true,
        message: "Verification request created. Email sending failed, but you can use the link below.",
        verificationId: verificationId,
        sentTo: verificationData.previousCompanyEmail,
        verificationLink: verificationLink,
        emailError: emailError.message
      });
    }
  } catch (error) {
    console.error("Error sending verification email:", error);
    res.status(500).json({
      error: "Failed to send verification email",
      message: error.message
    });
  }
});

// GET /api/previous-company-verifications/mappings - Get all applicant-company mappings
// Useful for debugging and understanding the mapping structure
router.get("/mappings", async (req, res) => {
  try {
    const { previousCompanyName, currentCompanyName, applicantEmail } = req.query;

    let mappingsQuery = collection(db, "applicantCompanyMappings");

    // Build query based on filters
    const conditions = [];
    if (previousCompanyName) {
      conditions.push(where("previousCompanyName", "==", previousCompanyName.trim()));
    }
    if (currentCompanyName) {
      conditions.push(where("currentCompanyName", "==", currentCompanyName.trim()));
    }
    if (applicantEmail) {
      conditions.push(where("applicantEmail", "==", applicantEmail.toLowerCase().trim()));
    }

    if (conditions.length > 0) {
      mappingsQuery = query(mappingsQuery, ...conditions);
    }

    const mappingsSnapshot = await getDocs(mappingsQuery);
    const mappings = [];

    mappingsSnapshot.forEach((doc) => {
      const data = doc.data();
      mappings.push({
        id: doc.id,
        ...data,
        createdAt: data.createdAt?.toDate?.()?.toISOString() || null,
        updatedAt: data.updatedAt?.toDate?.()?.toISOString() || null
      });
    });

    res.status(200).json({
      success: true,
      count: mappings.length,
      mappings: mappings
    });
  } catch (error) {
    console.error("Error fetching mappings:", error);
    res.status(500).json({
      error: "Failed to fetch mappings",
      message: error.message
    });
  }
});

export default router;
