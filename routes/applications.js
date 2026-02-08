import express from "express";
import { db } from "../config/firebase.js";
import { admin } from "../config/firebaseAdmin.js";
import { collection, addDoc, getDocs, query, where, Timestamp, getDoc, doc, updateDoc, arrayUnion } from "firebase/firestore";
import { parseResume, fetchResumeFromUrl, parsePdfBuffer } from "../services/resumeParser.js";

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

// Helper function to get resume PDF URL from Firebase Storage
async function getResumePdfUrl(resumeFileName, applicantEmail = null) {
  if (!resumeFileName || !admin) {
    return null;
  }

  try {
    const bucket = admin.storage().bucket();
    
    // Build search paths
    const searchPaths = [];
    if (applicantEmail) {
      const sanitizedEmail = applicantEmail.replace(/[^a-zA-Z0-9]/g, '_');
      searchPaths.push(`resumes/${sanitizedEmail}/${resumeFileName}`);
    }
    searchPaths.push(`resumes/${resumeFileName}`);
    
    // Search for the file
    for (const searchPath of searchPaths) {
      try {
        const fileRef = bucket.file(searchPath);
        const [exists] = await fileRef.exists();
        
        if (exists) {
          // Try public URL first
          try {
            const publicURL = `https://storage.googleapis.com/${bucket.name}/${searchPath}`;
            const testResponse = await fetch(publicURL, { method: 'HEAD' });
            if (testResponse.ok) {
              return publicURL;
            }
          } catch (error) {
            // Fall through to signed URL
          }
          
          // Generate signed URL
          const [url] = await fileRef.getSignedUrl({
            action: 'read',
            expires: Date.now() + 365 * 24 * 60 * 60 * 1000 // 1 year
          });
          return url;
        }
      } catch (error) {
        continue;
      }
    }
    
    // If not found in direct paths, search with timestamp prefix
    try {
      const [files] = await bucket.getFiles({ prefix: 'resumes/' });
      for (const file of files) {
        const fileName = file.name;
        // Check if file ends with the resumeFileName or contains it
        if (fileName.endsWith(resumeFileName) || 
            fileName.includes(resumeFileName.replace(/\s*\([0-9]+\)\s*/g, ''))) {
          const fileRef = bucket.file(fileName);
          const [exists] = await fileRef.exists();
          if (exists) {
            try {
              const publicURL = `https://storage.googleapis.com/${bucket.name}/${fileName}`;
              const testResponse = await fetch(publicURL, { method: 'HEAD' });
              if (testResponse.ok) {
                return publicURL;
              }
            } catch (error) {
              // Fall through to signed URL
            }
            
            const [url] = await fileRef.getSignedUrl({
              action: 'read',
              expires: Date.now() + 365 * 24 * 60 * 60 * 1000 // 1 year
            });
            return url;
          }
        }
      }
    } catch (error) {
      console.warn(`[APPLICATIONS] Error searching for resume file:`, error.message);
    }
    
    return null;
  } catch (error) {
    console.error(`[APPLICATIONS] Error fetching resume URL:`, error.message);
    return null;
  }
}

// POST /api/applications - Submit a job application
router.post("/", async (req, res) => {
  try {
    // Check if request body exists and is valid
    // Handle case where body might be undefined, null, or empty object
    if (!req.body || typeof req.body !== 'object') {
      console.error("Invalid request body detected:");
      console.error("Content-Type:", req.headers['content-type']);
      console.error("Body type:", typeof req.body);
      console.error("Body value:", req.body);
      
      return res.status(400).json({
        error: "Invalid request body",
        message: "Request body is missing or invalid. Please ensure Content-Type is 'application/json' and body contains valid JSON.",
        hint: "Make sure you're sending: Content-Type: application/json header and valid JSON in the request body.",
        received: req.body || null,
        contentType: req.headers['content-type'] || 'not set',
        bodyType: typeof req.body
      });
    }

    // Check if body is empty object
    if (Object.keys(req.body).length === 0) {
      return res.status(400).json({
        error: "Empty request body",
        message: "Request body is empty. Please include the required fields.",
        required: ["jobId", "applicantName", "applicantEmail"]
      });
    }

    const {
      jobId,
      applicantName,
      applicantEmail,
      companyName,
      companyEmail, // Email of the company who posted the job
      resumeUrl, // Optional: URL to resume if uploaded
      resumeText, // Optional: Resume text content (if provided directly)
      resumeFileName, // Optional: Name of the resume file
      coverLetter, // Optional: Cover letter text
      additionalInfo, // Optional: Any additional information
      currentCompany, // Current company where applicant is working
      currentDesignation, // Current job title/designation
      isCurrentlyWorking, // Boolean: true if currently employed
      yearsOfExperience // Years of experience
    } = req.body;

    // Validate required fields
    if (!jobId || !applicantName || !applicantEmail) {
      return res.status(400).json({
        error: "Missing required fields",
        required: ["jobId", "applicantName", "applicantEmail"],
        received: {
          jobId: jobId || null,
          applicantName: applicantName || null,
          applicantEmail: applicantEmail || null,
          companyName: companyName || null
        }
      });
    }

    // Verify that the job exists
    const jobDoc = await getDoc(doc(db, "jobs", jobId));
    if (!jobDoc.exists()) {
      return res.status(404).json({
        error: "Job not found"
      });
    }

    const jobData = jobDoc.data();

    // Use companyName from job if not provided in request
    const finalCompanyName = companyName || jobData.companyName || jobData.company || "Unknown Company";

    // Check if user already applied for this job
    const existingApplicationsQuery = query(
      collection(db, "applications"),
      where("jobId", "==", jobId),
      where("applicantEmail", "==", applicantEmail.toLowerCase().trim())
    );
    const existingApplications = await getDocs(existingApplicationsQuery);

    if (!existingApplications.empty) {
      return res.status(409).json({
        error: "You have already applied for this job"
      });
    }

    // Parse resume using Gemini AI if resume text or URL is provided
    let parsedResumeData = null;
    let resumeContent = resumeText || "";
    let finalResumeUrl = resumeUrl || "";
    let finalResumeFileName = resumeFileName || "";

    // First, check if parsed resume data already exists in resumeMetadata collection
    // This avoids re-parsing if the resume was already parsed during upload
    if (resumeFileName && !parsedResumeData) {
      try {
        // Try to find resume metadata by fileName field (more reliable than document ID)
        const metadataQuery = query(
          collection(db, "resumeMetadata"),
          where("fileName", "==", resumeFileName)
        );
        const metadataSnapshot = await getDocs(metadataQuery);
        
        if (!metadataSnapshot.empty) {
          // Found by fileName - use the first match
          const metadata = metadataSnapshot.docs[0].data();
          if (metadata.parsedResume) {
            parsedResumeData = metadata.parsedResume;
            resumeContent = resumeContent || metadata.resumeText || "";
            finalResumeUrl = finalResumeUrl || metadata.downloadURL || "";
            finalResumeFileName = resumeFileName; // Keep original filename
            console.log(`[APPLICATION] Found existing parsed resume data by fileName "${resumeFileName}": ${parsedResumeData.companies?.length || 0} companies`);
            console.log(`[APPLICATION] Using storageFileName from metadata: ${metadata.storageFileName || 'N/A'}`);
          }
        } else {
          // If not found by fileName, try by storageFileName (document ID approach)
          const possibleStoragePaths = resumeFileName.includes('/')
            ? [resumeFileName]
            : [
                `resumes/${resumeFileName}`,
                `resumes/${applicantEmail.toLowerCase().trim()}/${resumeFileName}`,
                resumeFileName
              ];
          
          for (const storagePath of possibleStoragePaths) {
            try {
              // Convert storage path to document ID (replace slashes with underscores)
              const docId = storagePath.replace(/\//g, '_').replace(/[^a-zA-Z0-9_]/g, '_');
              const metadataDoc = await getDoc(doc(db, "resumeMetadata", docId));
              
              if (metadataDoc.exists()) {
                const metadata = metadataDoc.data();
                if (metadata.parsedResume) {
                  parsedResumeData = metadata.parsedResume;
                  resumeContent = resumeContent || metadata.resumeText || "";
                  finalResumeUrl = finalResumeUrl || metadata.downloadURL || "";
                  finalResumeFileName = resumeFileName;
                  console.log(`[APPLICATION] Found existing parsed resume data by storagePath "${storagePath}": ${parsedResumeData.companies?.length || 0} companies`);
                  break; // Found existing data, no need to re-parse
                }
              }
            } catch (metadataError) {
              // Continue to next path or fall back to parsing
              continue;
            }
          }
        }
      } catch (error) {
        console.warn("[APPLICATION] Could not check resume metadata:", error.message);
        // Continue with normal parsing flow
      }
    }

    // If resumeFileName is provided but no resumeUrl/resumeText, fetch from Firebase Storage
    // resumeFileName can be either:
    // 1. Simple filename (e.g., "resume.pdf") - will search in storage with timestamp prefix
    // 2. Full storage path (e.g., "resumes/user@email.com/1234567890_resume.pdf") - direct access
    if (resumeFileName && !resumeUrl && !resumeText && admin) {
      try {
        console.log(`[APPLICATION] Fetching resume from Firebase Storage: ${resumeFileName}`);
        
        const bucket = admin.storage().bucket();
        
        // Determine search paths
        // If resumeFileName includes slashes, it's likely a full storage path
        const searchPaths = resumeFileName.includes('/')
          ? [resumeFileName] // Use as-is if it's a full path
          : [
              `resumes/${resumeFileName}`, // Try in resumes/ root
              `resumes/${applicantEmail.toLowerCase().trim()}/${resumeFileName}`, // Try in user folder
              resumeFileName // Try as-is
            ];

        let fileRef = null;
        let foundPath = null;

        // First, try the direct paths
        for (const path of searchPaths) {
          try {
            fileRef = bucket.file(path);
            const [exists] = await fileRef.exists();
            if (exists) {
              foundPath = path;
              console.log(`[APPLICATION] Found file at: ${foundPath}`);
              break;
            }
          } catch (error) {
            // Continue to next path
            continue;
          }
        }

        // If not found and it's a simple filename, search for files with timestamp prefix
        // Files are stored as: resumes/{timestamp}_{filename}
        // Example: resumes/1770480957085_testResume_2_.pdf
        if ((!fileRef || !foundPath) && !resumeFileName.includes('/')) {
          try {
            console.log(`[APPLICATION] Searching for file with pattern: resumes/*_${resumeFileName}`);
            
            // Sanitize filename for comparison (remove special chars that were replaced during upload)
            const sanitizedFileName = resumeFileName.replace(/[^a-zA-Z0-9.-]/g, '_');
            
            // Search all files in resumes/ folder
            const [files] = await bucket.getFiles({ prefix: 'resumes/' });
            for (const file of files) {
              const fileName = file.name;
              const fileNameWithoutPrefix = fileName.replace(/^resumes\//, '');
              
              // Check if it matches the search path (exact or with timestamp prefix)
              if (fileName === `resumes/${resumeFileName}` ||
                  fileNameWithoutPrefix.endsWith(`_${resumeFileName}`) ||
                  fileNameWithoutPrefix.endsWith(`_${sanitizedFileName}`) ||
                  fileNameWithoutPrefix === resumeFileName ||
                  fileNameWithoutPrefix === sanitizedFileName ||
                  // Handle cases where resumeFileName differs from stored filename
                  // e.g., searching for "testResume(2).pdf" but stored as "1770533093926_testResume_2_.pdf"
                  (fileNameWithoutPrefix.match(/^\d+_/) && 
                   fileNameWithoutPrefix.replace(/^\d+_/, '').replace(/\.pdf$/i, '').toLowerCase() === 
                   sanitizedFileName.replace(/\.pdf$/i, '').toLowerCase())) {
                fileRef = bucket.file(fileName);
                const [exists] = await fileRef.exists();
                if (exists) {
                  foundPath = fileName;
                  console.log(`[APPLICATION] Found file in search at: ${foundPath}`);
                  break;
                }
              }
            }
            
            // If still not found, try fuzzy matching (filename contains search path or vice versa)
            if (!fileRef || !foundPath) {
              console.log(`[APPLICATION] Trying fuzzy match for: ${resumeFileName}`);
              const searchBaseName = resumeFileName.replace(/\s*\([0-9]+\)\s*/g, '').replace(/\.pdf$/i, '').toLowerCase();
              
              for (const file of files) {
                const fileName = file.name;
                const fileNameWithoutPrefix = fileName.replace(/^resumes\/\d+_/, '').replace(/\.pdf$/i, '');
                const storedBaseName = fileNameWithoutPrefix.replace(/\s*\([0-9]+\)\s*/g, '').replace(/[^a-zA-Z0-9]/g, '_').toLowerCase();
                
                // Check if base names match (ignoring "(1)" variations and special chars)
                if (storedBaseName === searchBaseName ||
                    fileNameWithoutPrefix.toLowerCase().includes(searchBaseName) ||
                    searchBaseName.includes(storedBaseName)) {
                  fileRef = bucket.file(fileName);
                  const [exists] = await fileRef.exists();
                  if (exists) {
                    foundPath = fileName;
                    console.log(`[APPLICATION] Found file via fuzzy match at: ${foundPath}`);
                    break;
                  }
                }
              }
            }
          } catch (error) {
            console.warn("[APPLICATION] Could not search for file:", error.message);
          }
        }

        // If file found, get metadata and content
        if (fileRef && foundPath) {
          try {
            // Get file metadata
            const [metadata] = await fileRef.getMetadata();
            
            // Get download URL
            try {
              finalResumeUrl = `https://storage.googleapis.com/${bucket.name}/${foundPath}`;
              // Test if publicly accessible
              const testResponse = await fetch(finalResumeUrl, { method: 'HEAD' });
              if (!testResponse.ok) {
                // Generate signed URL if not public
                const [url] = await fileRef.getSignedUrl({
                  action: 'read',
                  expires: Date.now() + 365 * 24 * 60 * 60 * 1000 // 1 year
                });
                finalResumeUrl = url;
              }
            } catch (urlError) {
              // Generate signed URL as fallback
              const [url] = await fileRef.getSignedUrl({
                action: 'read',
                expires: Date.now() + 365 * 24 * 60 * 60 * 1000 // 1 year
              });
              finalResumeUrl = url;
            }
            
            finalResumeFileName = resumeFileName; // Keep original filename
            
            // Try to fetch content if it's a text file or PDF
            try {
              const [buffer] = await fileRef.download();
              const contentType = metadata.contentType || '';
              if (contentType.includes('text/') || contentType.includes('application/json')) {
                resumeContent = buffer.toString('utf-8');
              } else if (contentType === 'application/pdf') {
                // Parse PDF directly from buffer
                try {
                  resumeContent = await parsePdfBuffer(buffer);
                  console.log(`[APPLICATION] Extracted ${resumeContent.length} characters from PDF`);
                } catch (pdfError) {
                  console.warn(`[APPLICATION] Could not parse PDF:`, pdfError.message);
                }
              }
            } catch (fetchError) {
              console.warn(`[APPLICATION] Could not fetch text content:`, fetchError.message);
            }
            
            console.log(`[APPLICATION] Found resume in Firebase Storage at: ${foundPath}`);
          } catch (error) {
            console.warn(`[APPLICATION] Error processing found file:`, error.message);
          }
        } else {
          console.warn(`[APPLICATION] Could not find resume file in Firebase Storage: ${resumeFileName}`);
        }
      } catch (error) {
        console.error(`[APPLICATION] Error fetching resume from Firebase Storage:`, error.message);
      }
    }

    if (finalResumeUrl && !resumeContent) {
      try {
        // Fetch resume from URL if only URL is provided
        resumeContent = await fetchResumeFromUrl(finalResumeUrl);
      } catch (error) {
        console.warn("Could not fetch resume from URL, proceeding without parsing:", error.message);
      }
    }

    // Parse resume with Gemini AI if content is available and not already parsed
    if (!parsedResumeData && resumeContent && resumeContent.trim().length > 0) {
      try {
        parsedResumeData = await parseResume(resumeContent);
        console.log("[APPLICATION] Resume parsed successfully:", parsedResumeData.companies?.length || 0, "companies found");
      } catch (error) {
        console.error("Error parsing resume with Gemini AI:", error);
        // Continue with application even if parsing fails
        // You can choose to return error here if parsing is critical
      }
    } else if (parsedResumeData) {
      console.log("[APPLICATION] Using existing parsed resume data (from upload)");
    }

    // Create application document
    const applicationData = {
      jobId: jobId,
      jobTitle: jobData.role || "N/A",
      applicantName: applicantName.trim(),
      applicantEmail: applicantEmail.toLowerCase().trim(),
      companyName: finalCompanyName.trim(),
      companyEmail: companyEmail || jobData.postedByEmail || "",
      resumeUrl: finalResumeUrl || resumeUrl || "", // Use fetched URL if available
      resumeText: resumeText || resumeContent || "", // Store resume text
      resumeFileName: finalResumeFileName || resumeFileName || "", // Store resume file name
      coverLetter: coverLetter || "",
      additionalInfo: additionalInfo || "",
      parsedResume: parsedResumeData, // Store parsed resume data in JSON format
      currentCompany: currentCompany || "", // Current company name
      currentDesignation: currentDesignation || "", // Current designation
      isCurrentlyWorking: isCurrentlyWorking || false, // Whether currently working
      yearsOfExperience: yearsOfExperience || "", // Years of experience
      status: "pending", // pending, reviewed, accepted, rejected
      appliedDate: Timestamp.now(),
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    };

    // Add to Firestore
    const docRef = await addDoc(collection(db, "applications"), applicationData);

    // If applicant is currently working, create a verification request for current company
    if (isCurrentlyWorking && currentCompany && currentCompany.trim()) {
      try {
        // Import and call the function to create current company verification
        const { createCurrentCompanyVerification } = await import("./currentCompanyVerifications.js");
        await createCurrentCompanyVerification({
          applicationId: docRef.id,
          applicantEmail: applicantEmail.toLowerCase().trim(),
          applicantName: applicantName.trim(),
          currentCompanyName: currentCompany.trim(),
          currentDesignation: currentDesignation || "",
          yearsOfExperience: yearsOfExperience || "",
          resumeUrl: finalResumeUrl || resumeUrl || "",
          resumeText: resumeText || resumeContent || "",
          resumeFileName: finalResumeFileName || resumeFileName || "",
          applyingToCompanyName: finalCompanyName.trim(),
          jobId: jobId,
          jobTitle: jobData.role || "N/A"
        });
        console.log(`[APPLICATION] Created current company verification for ${currentCompany}`);
      } catch (error) {
        console.error("[APPLICATION] Error creating current company verification:", error);
        // Don't fail the application if verification creation fails
      }
    }

    // Create previous company verifications from parsed resume data
    // This automatically creates verification requests for all previous companies found in the resume
    if (parsedResumeData && parsedResumeData.companies && Array.isArray(parsedResumeData.companies)) {
      try {
        // Normalize company name for comparison
        const normalizeCompanyName = (name) => {
          if (!name) return '';
          return name.toLowerCase()
            .replace(/\s+/g, ' ')
            .replace(/\b(inc|llc|ltd|corp|corporation|company|co)\b\.?/gi, '')
            .trim();
        };

        const currentCompanyNormalized = currentCompany ? normalizeCompanyName(currentCompany) : '';
        const applyingToCompanyNormalized = normalizeCompanyName(finalCompanyName);

        // Create verifications for each company in parsed resume (excluding current company)
        for (const company of parsedResumeData.companies) {
          if (!company || !company.company) continue;

          const companyNameNormalized = normalizeCompanyName(company.company);
          
          // Skip if this is the current company or the company they're applying to
          if (companyNameNormalized === currentCompanyNormalized || 
              companyNameNormalized === applyingToCompanyNormalized) {
            console.log(`[APPLICATION] Skipping verification for current/applying company: ${company.company}`);
            continue;
          }

          // Check if verification already exists
          const existingVerificationQuery = query(
            collection(db, "previousCompanyVerifications"),
            where("applicantEmail", "==", applicantEmail.toLowerCase().trim()),
            where("previousCompanyName", "==", company.company.trim()),
            where("applicationId", "==", docRef.id)
          );
          const existingVerificationSnapshot = await getDocs(existingVerificationQuery);

          if (!existingVerificationSnapshot.empty) {
            console.log(`[APPLICATION] Previous company verification already exists for ${company.company}`);
            continue;
          }

          // Create previous company verification
          try {
            const verificationData = {
              applicantEmail: applicantEmail.toLowerCase().trim(),
              applicantName: applicantName.trim(),
              previousCompanyName: company.company.trim(),
              previousCompanyEmail: "", // Email not available from parsed resume, can be updated later
              position: company.position || "",
              duration: company.duration || "",
              applicationId: docRef.id,
              currentCompanyName: finalCompanyName.trim(),
              resumeUrl: finalResumeUrl || resumeUrl || "",
              resumeText: resumeText || resumeContent || "",
              verified: false,
              verifiedBy: null,
              verifiedByEmail: null,
              verifiedAt: null,
              comments: [],
              createdAt: Timestamp.now(),
              updatedAt: Timestamp.now()
            };

            const verificationDocRef = await addDoc(collection(db, "previousCompanyVerifications"), verificationData);
            console.log(`[APPLICATION] Created previous company verification for ${company.company} (ID: ${verificationDocRef.id})`);

            // Also create mapping for easier querying
            const mappingData = {
              applicantEmail: applicantEmail.toLowerCase().trim(),
              applicantName: applicantName || "",
              previousCompanyName: company.company.trim(),
              previousCompanyEmail: "",
              currentCompanyName: finalCompanyName.trim(),
              applicationId: docRef.id,
              verificationId: verificationDocRef.id,
              createdAt: Timestamp.now(),
              updatedAt: Timestamp.now()
            };

            // Check if mapping already exists
            const mappingQuery = query(
              collection(db, "applicantCompanyMappings"),
              where("applicantEmail", "==", applicantEmail.toLowerCase().trim()),
              where("previousCompanyName", "==", company.company.trim()),
              where("currentCompanyName", "==", finalCompanyName.trim())
            );
            const existingMappingSnapshot = await getDocs(mappingQuery);

            if (existingMappingSnapshot.empty) {
              await addDoc(collection(db, "applicantCompanyMappings"), mappingData);
              console.log(`[APPLICATION] Created mapping for ${company.company}`);
            } else {
              // Update existing mapping
              const existingMappingDoc = existingMappingSnapshot.docs[0];
              await updateDoc(existingMappingDoc.ref, {
                verificationId: verificationDocRef.id,
                applicationId: docRef.id,
                updatedAt: Timestamp.now()
              });
              console.log(`[APPLICATION] Updated existing mapping for ${company.company}`);
            }
          } catch (verificationError) {
            console.error(`[APPLICATION] Error creating verification for ${company.company}:`, verificationError.message);
            // Continue with other companies even if one fails
          }
        }
      } catch (error) {
        console.error("[APPLICATION] Error creating previous company verifications:", error);
        // Don't fail the application if verification creation fails
      }
    }

    res.status(201).json({
      success: true,
      message: "Application submitted successfully!",
      applicationId: docRef.id,
      application: {
        id: docRef.id,
        ...applicationData,
        appliedDate: applicationData.appliedDate.toDate().toISOString()
      }
    });
  } catch (error) {
    console.error("Error creating application:", error);
    res.status(500).json({
      error: "Failed to submit application",
      message: error.message
    });
  }
});

// GET /api/applications/job/:jobId - Get all applications for a specific job (authorized for job poster)
router.get("/job/:jobId", async (req, res) => {
  try {
    const { jobId } = req.params;
    const { companyEmail, userEmail } = req.query; // Authorization: company email or user email

    if (!companyEmail && !userEmail) {
      return res.status(400).json({
        error: "Company email or user email is required for authorization"
      });
    }

    // Get the job to verify authorization
    const jobDoc = await getDoc(doc(db, "jobs", jobId));
    if (!jobDoc.exists()) {
      return res.status(404).json({
        error: "Job not found"
      });
    }

    const jobData = jobDoc.data();
    const authEmail = companyEmail || userEmail;

    // Authorization check - check email match
    let isAuthorized = false;
    if (authEmail && jobData.postedByEmail && authEmail.toLowerCase() === jobData.postedByEmail.toLowerCase()) {
      isAuthorized = true;
    }

    // If userEmail provided, also check if user's registered company name matches job's company name
    if (!isAuthorized && userEmail) {
      const userCompanyName = await getUserCompanyName(userEmail);
      if (userCompanyName && jobData.companyName && 
          userCompanyName.toLowerCase() === jobData.companyName.toLowerCase()) {
        isAuthorized = true;
      }
    }

    if (!isAuthorized) {
      return res.status(403).json({
        error: "Unauthorized: You can only view applications for jobs from your company"
      });
    }

    // Get all applications for this job
    const applicationsQuery = query(
      collection(db, "applications"),
      where("jobId", "==", jobId)
    );
    const querySnapshot = await getDocs(applicationsQuery);
    const applications = [];

    for (const appDoc of querySnapshot.docs) {
      const data = appDoc.data();
      // Format comments dates
      const formattedComments = (data.comments || []).map(comment => ({
        ...comment,
        createdAt: comment.createdAt?.toDate?.()?.toISOString() || comment.createdAt || new Date().toISOString(),
        updatedAt: comment.updatedAt?.toDate?.()?.toISOString() || comment.updatedAt || null
      }));
      
      // Get resume PDF URL - use existing resumeUrl or fetch from Firebase Storage
      let resumePdfUrl = data.resumeUrl || "";
      if (!resumePdfUrl && data.resumeFileName) {
        resumePdfUrl = await getResumePdfUrl(data.resumeFileName, data.applicantEmail) || "";
      }
      
      // Get previous company verifications for this application
      const verificationsQuery = query(
        collection(db, "previousCompanyVerifications"),
        where("applicationId", "==", appDoc.id)
      );
      const verificationsSnapshot = await getDocs(verificationsQuery);
      const previousCompanyVerifications = [];
      
      verificationsSnapshot.forEach((verificationDoc) => {
        const verificationData = verificationDoc.data();
        const formattedVerificationComments = (verificationData.comments || []).map(comment => ({
          ...comment,
          createdAt: comment.createdAt?.toDate?.()?.toISOString() || comment.createdAt || new Date().toISOString(),
          updatedAt: comment.updatedAt?.toDate?.()?.toISOString() || comment.updatedAt || null
        }));
        
        previousCompanyVerifications.push({
          id: verificationDoc.id,
          previousCompanyName: verificationData.previousCompanyName,
          previousCompanyEmail: verificationData.previousCompanyEmail,
          position: verificationData.position,
          duration: verificationData.duration,
          verified: verificationData.verified || false,
          verifiedBy: verificationData.verifiedBy || null,
          verifiedByEmail: verificationData.verifiedByEmail || null,
          verifiedAt: verificationData.verifiedAt?.toDate?.()?.toISOString() || null,
          comments: formattedVerificationComments,
          resumeUrl: verificationData.resumeUrl || "",
          resumeText: verificationData.resumeText || ""
        });
      });
      
      applications.push({
        id: appDoc.id,
        jobId: data.jobId,
        jobTitle: data.jobTitle,
        applicantName: data.applicantName,
        applicantEmail: data.applicantEmail,
        companyName: data.companyName,
        resumeUrl: resumePdfUrl,
        resumeFileName: data.resumeFileName || null, // Include resumeFileName for reference
        coverLetter: data.coverLetter || "",
        additionalInfo: data.additionalInfo || "",
        parsedResume: data.parsedResume || null, // Include parsed resume data
        comments: formattedComments, // Include formatted comments array
        verified: data.verified || false, // Include verification status
        verifiedAt: data.verifiedAt?.toDate?.()?.toISOString() || null,
        status: data.status || "pending",
        appliedDate: data.appliedDate?.toDate?.()?.toISOString() || data.appliedDate || new Date().toISOString(),
        previousCompanyVerifications: previousCompanyVerifications // Include previous company verifications
      });
    }

    // Sort by applied date (newest first)
    applications.sort((a, b) => new Date(b.appliedDate) - new Date(a.appliedDate));

    res.status(200).json({
      success: true,
      jobTitle: jobData.role,
      companyName: jobData.companyName,
      count: applications.length,
      applications
    });
  } catch (error) {
    console.error("Error fetching applications:", error);
    res.status(500).json({
      error: "Failed to fetch applications",
      message: error.message
    });
  }
});

// GET /api/applications/my-company - Get all applications for the logged-in user's company
router.get("/my-company", async (req, res) => {
  try {
    const { userEmail } = req.query; // User's email from frontend

    if (!userEmail) {
      return res.status(400).json({
        error: "User email is required"
      });
    }

    // Get user's company name from registration
    const userCompanyName = await getUserCompanyName(userEmail);
    
    if (!userCompanyName) {
      return res.status(404).json({
        error: "User not found or company name not set. Please ensure you registered with a company name."
      });
    }

    // Get all jobs posted by this company
    const jobsQuery = query(
      collection(db, "jobs"),
      where("companyName", "==", userCompanyName.trim())
    );
    const jobsSnapshot = await getDocs(jobsQuery);

    if (jobsSnapshot.empty) {
      return res.status(200).json({
        success: true,
        companyName: userCompanyName,
        count: 0,
        applications: [],
        message: "No jobs found for your company"
      });
    }

    // Verify authorization - check if the email matches any of the jobs
    let isAuthorized = false;
    const jobIds = [];
    
    jobsSnapshot.forEach((doc) => {
      const jobData = doc.data();
      jobIds.push(doc.id);
      if (jobData.postedByEmail && jobData.postedByEmail.toLowerCase() === userEmail.toLowerCase()) {
        isAuthorized = true;
      }
    });

    // Also allow if user's company name matches (even if email doesn't match exactly)
    // This handles cases where multiple users from same company post jobs
    if (!isAuthorized) {
      // Check if user's company name matches the job's company name
      const matchingJobs = jobsSnapshot.docs.filter(doc => {
        const jobData = doc.data();
        return jobData.companyName && jobData.companyName.toLowerCase() === userCompanyName.toLowerCase();
      });
      
      if (matchingJobs.length > 0) {
        isAuthorized = true;
        matchingJobs.forEach(doc => {
          if (!jobIds.includes(doc.id)) {
            jobIds.push(doc.id);
          }
        });
      }
    }

    if (!isAuthorized) {
      return res.status(403).json({
        error: "Unauthorized: You can only view applications for your company"
      });
    }

    // Get all applications for these jobs
    const allApplications = [];
    
    for (const jobId of jobIds) {
      const applicationsQuery = query(
        collection(db, "applications"),
        where("jobId", "==", jobId)
      );
      const applicationsSnapshot = await getDocs(applicationsQuery);
      
      for (const appDoc of applicationsSnapshot.docs) {
        const data = appDoc.data();
        // Format comments dates
        const formattedComments = (data.comments || []).map(comment => ({
          ...comment,
          createdAt: comment.createdAt?.toDate?.()?.toISOString() || comment.createdAt || new Date().toISOString(),
          updatedAt: comment.updatedAt?.toDate?.()?.toISOString() || comment.updatedAt || null
        }));
        
        // Get resume PDF URL - use existing resumeUrl or fetch from Firebase Storage
        let resumePdfUrl = data.resumeUrl || "";
        if (!resumePdfUrl && data.resumeFileName) {
          resumePdfUrl = await getResumePdfUrl(data.resumeFileName, data.applicantEmail) || "";
        }
        
        // Get previous company verifications for this application
        // IMPORTANT: Include ALL verifications (both verified and pending) - do not filter by verified status
        const verificationsQuery = query(
          collection(db, "previousCompanyVerifications"),
          where("applicationId", "==", appDoc.id)
        );
        const verificationsSnapshot = await getDocs(verificationsQuery);
        const previousCompanyVerifications = [];
        
        verificationsSnapshot.forEach((verificationDoc) => {
          const verificationData = verificationDoc.data();
          const formattedVerificationComments = (verificationData.comments || []).map(comment => ({
            ...comment,
            createdAt: comment.createdAt?.toDate?.()?.toISOString() || comment.createdAt || new Date().toISOString(),
            updatedAt: comment.updatedAt?.toDate?.()?.toISOString() || comment.updatedAt || null
          }));
          
          // Include ALL verifications regardless of verified status (both verified=true and verified=false)
          previousCompanyVerifications.push({
            id: verificationDoc.id,
            previousCompanyName: verificationData.previousCompanyName,
            previousCompanyEmail: verificationData.previousCompanyEmail,
            position: verificationData.position,
            duration: verificationData.duration,
            verified: verificationData.verified || false, // Include verified status
            verifiedBy: verificationData.verifiedBy || null,
            verifiedByEmail: verificationData.verifiedByEmail || null,
            verifiedAt: verificationData.verifiedAt?.toDate?.()?.toISOString() || null,
            comments: formattedVerificationComments,
            resumeUrl: verificationData.resumeUrl || "",
            resumeText: verificationData.resumeText || ""
          });
        });
        
        console.log(`[APPLICATIONS] Found ${previousCompanyVerifications.length} previous company verifications for application ${appDoc.id} (verified: ${previousCompanyVerifications.filter(v => v.verified).length}, pending: ${previousCompanyVerifications.filter(v => !v.verified).length})`);
        
        allApplications.push({
          id: appDoc.id,
          jobId: data.jobId,
          jobTitle: data.jobTitle,
          applicantName: data.applicantName,
          applicantEmail: data.applicantEmail,
          companyName: data.companyName,
          resumeUrl: resumePdfUrl,
          resumeFileName: data.resumeFileName || null, // Include resumeFileName for reference
          coverLetter: data.coverLetter || "",
          additionalInfo: data.additionalInfo || "",
          parsedResume: data.parsedResume || null, // Include parsed resume data
          comments: formattedComments, // Include formatted comments array
          verified: data.verified || false, // Include verification status
          verifiedAt: data.verifiedAt?.toDate?.()?.toISOString() || null,
          status: data.status || "pending",
          appliedDate: data.appliedDate?.toDate?.()?.toISOString() || data.appliedDate || new Date().toISOString(),
          previousCompanyVerifications: previousCompanyVerifications // Include previous company verifications
        });
      }
    }

    // Sort by applied date (newest first)
    allApplications.sort((a, b) => new Date(b.appliedDate) - new Date(a.appliedDate));

    res.status(200).json({
      success: true,
      companyName: userCompanyName,
      count: allApplications.length,
      applications: allApplications
    });
  } catch (error) {
    console.error("Error fetching company applications:", error);
    res.status(500).json({
      error: "Failed to fetch applications",
      message: error.message
    });
  }
});

// GET /api/applications/company/:companyName - Get all applications for a company (authorized)
// This endpoint supports filtering by user's registered company name
router.get("/company/:companyName", async (req, res) => {
  try {
    const { companyName } = req.params;
    const { companyEmail, userEmail } = req.query; // Authorization: company email or user email

    if (!companyEmail && !userEmail) {
      return res.status(400).json({
        error: "Company email or user email is required for authorization"
      });
    }

    // Determine the company name to use
    let finalCompanyName = companyName.trim();
    
    // If userEmail is provided, get company name from user registration and use that
    if (userEmail) {
      const userCompanyName = await getUserCompanyName(userEmail);
      
      if (!userCompanyName) {
        return res.status(404).json({
          error: "User not found or company name not set. Please ensure you registered with a company name."
        });
      }

      // Use the user's registered company name (ignore URL param if userEmail provided)
      finalCompanyName = userCompanyName.trim();
      
      // Optional: Verify URL param matches user's company (for security)
      // But allow it to work even if URL param is different
      if (companyName.toLowerCase() !== userCompanyName.toLowerCase()) {
        console.log(`[WARNING] URL company name "${companyName}" doesn't match user's company "${userCompanyName}". Using user's company.`);
      }
    }

    // Get all jobs posted by this company
    const jobsQuery = query(
      collection(db, "jobs"),
      where("companyName", "==", finalCompanyName.trim())
    );
    const jobsSnapshot = await getDocs(jobsQuery);

    if (jobsSnapshot.empty) {
      return res.status(200).json({
        success: true,
        companyName: finalCompanyName,
        count: 0,
        applications: [],
        message: "No jobs found for this company"
      });
    }

    // Authorization check
    let isAuthorized = false;
    const jobIds = [];
    
    if (userEmail) {
      // If userEmail provided, authorize if user's company name matches job's company name
      const userCompanyName = await getUserCompanyName(userEmail);
      
      jobsSnapshot.forEach((doc) => {
        const jobData = doc.data();
        jobIds.push(doc.id);
        
        // Authorize if user's company matches job's company
        if (userCompanyName && jobData.companyName && 
            userCompanyName.toLowerCase() === jobData.companyName.toLowerCase()) {
          isAuthorized = true;
        }
      });
    } else if (companyEmail) {
      // If companyEmail provided, authorize if email matches job poster's email
      jobsSnapshot.forEach((doc) => {
        const jobData = doc.data();
        jobIds.push(doc.id);
        if (jobData.postedByEmail && jobData.postedByEmail.toLowerCase() === companyEmail.toLowerCase()) {
          isAuthorized = true;
        }
      });
    }

    if (!isAuthorized) {
      return res.status(403).json({
        error: "Unauthorized: You can only view applications for your company"
      });
    }

    // Get all applications for these jobs
    const allApplications = [];
    
    console.log(`[COMPANY APPLICATIONS] Fetching applications for company: ${finalCompanyName}`);
    console.log(`[COMPANY APPLICATIONS] Found ${jobIds.length} jobs for this company`);
    
    for (const jobId of jobIds) {
      const applicationsQuery = query(
        collection(db, "applications"),
        where("jobId", "==", jobId)
      );
      const applicationsSnapshot = await getDocs(applicationsQuery);
      
      for (const doc of applicationsSnapshot.docs) {
        const data = doc.data();
        // Format comments dates
        const formattedComments = (data.comments || []).map(comment => ({
          ...comment,
          createdAt: comment.createdAt?.toDate?.()?.toISOString() || comment.createdAt || new Date().toISOString(),
          updatedAt: comment.updatedAt?.toDate?.()?.toISOString() || comment.updatedAt || null
        }));
        
        // Get resume PDF URL - use existing resumeUrl or fetch from Firebase Storage
        let resumePdfUrl = data.resumeUrl || "";
        if (!resumePdfUrl && data.resumeFileName) {
          resumePdfUrl = await getResumePdfUrl(data.resumeFileName, data.applicantEmail) || "";
        }
        
        // Get previous company verifications for this application
        const verificationsQuery = query(
          collection(db, "previousCompanyVerifications"),
          where("applicationId", "==", doc.id)
        );
        const verificationsSnapshot = await getDocs(verificationsQuery);
        const previousCompanyVerifications = [];
        
        verificationsSnapshot.forEach((verificationDoc) => {
          const verificationData = verificationDoc.data();
          const formattedVerificationComments = (verificationData.comments || []).map(comment => ({
            ...comment,
            createdAt: comment.createdAt?.toDate?.()?.toISOString() || comment.createdAt || new Date().toISOString(),
            updatedAt: comment.updatedAt?.toDate?.()?.toISOString() || comment.updatedAt || null
          }));
          
          previousCompanyVerifications.push({
            id: verificationDoc.id,
            previousCompanyName: verificationData.previousCompanyName,
            previousCompanyEmail: verificationData.previousCompanyEmail,
            position: verificationData.position,
            duration: verificationData.duration,
            verified: verificationData.verified || false,
            verifiedBy: verificationData.verifiedBy || null,
            verifiedByEmail: verificationData.verifiedByEmail || null,
            verifiedAt: verificationData.verifiedAt?.toDate?.()?.toISOString() || null,
            comments: formattedVerificationComments,
            resumeUrl: verificationData.resumeUrl || "",
            resumeText: verificationData.resumeText || ""
          });
        });
        
        allApplications.push({
          id: doc.id,
          jobId: data.jobId,
          jobTitle: data.jobTitle,
          applicantName: data.applicantName,
          applicantEmail: data.applicantEmail,
          companyName: data.companyName,
          resumeUrl: resumePdfUrl,
          resumeFileName: data.resumeFileName || null, // Include resumeFileName for reference
          coverLetter: data.coverLetter || "",
          additionalInfo: data.additionalInfo || "",
          parsedResume: data.parsedResume || null, // Include parsed resume data
          comments: formattedComments, // Include formatted comments array
          verified: data.verified || false, // Include verification status
          verifiedAt: data.verifiedAt?.toDate?.()?.toISOString() || null,
          status: data.status || "pending",
          appliedDate: data.appliedDate?.toDate?.()?.toISOString() || data.appliedDate || new Date().toISOString(),
          previousCompanyVerifications: previousCompanyVerifications // Include previous company verifications with comments
        });
      }
    }

    // Sort by applied date (newest first)
    allApplications.sort((a, b) => new Date(b.appliedDate) - new Date(a.appliedDate));

    console.log(`[COMPANY APPLICATIONS] Returning ${allApplications.length} applications for company: ${finalCompanyName}`);

    res.status(200).json({
      success: true,
      companyName: finalCompanyName,
      count: allApplications.length,
      applications: allApplications
    });
  } catch (error) {
    console.error("Error fetching company applications:", error);
    res.status(500).json({
      error: "Failed to fetch applications",
      message: error.message
    });
  }
});

// GET /api/applications/my-applications - Get all applications submitted by a user
router.get("/my-applications", async (req, res) => {
  try {
    const { applicantEmail } = req.query;

    if (!applicantEmail) {
      return res.status(400).json({
        error: "Applicant email is required"
      });
    }

    // Get all applications by this applicant
    const applicationsQuery = query(
      collection(db, "applications"),
      where("applicantEmail", "==", applicantEmail.toLowerCase().trim())
    );
    const querySnapshot = await getDocs(applicationsQuery);
    const applications = [];

    for (const appDoc of querySnapshot.docs) {
      const data = appDoc.data();
      // Format comments to match frontend expected structure
      // Frontend expects: _id, text, addedBy, addedByEmail, addedAt
      // Backend stores: id, comment, addedBy, addedByEmail, createdAt
      const formattedComments = (data.comments || [])
        .map(comment => ({
          _id: comment.id || comment._id || Date.now().toString(),
          text: comment.comment || comment.text || "",
          addedBy: comment.addedBy || comment.addedBy || "Anonymous",
          addedByEmail: comment.addedByEmail || comment.addedByEmail || "",
          addedAt: comment.createdAt?.toDate?.()?.toISOString() || comment.addedAt || comment.createdAt || new Date().toISOString(),
          // Also include original fields for backward compatibility
          id: comment.id || comment._id,
          comment: comment.comment || comment.text,
          addedBy: comment.addedBy || comment.addedBy,
          addedByEmail: comment.addedByEmail || comment.addedByEmail,
          createdAt: comment.createdAt?.toDate?.()?.toISOString() || comment.createdAt || comment.addedAt,
          updatedAt: comment.updatedAt?.toDate?.()?.toISOString() || comment.updatedAt || null
        }))
        .sort((a, b) => new Date(b.addedAt || b.createdAt) - new Date(a.addedAt || a.createdAt)); // Sort by date (newest first)
      
      // Get previous company verifications for this application
      const verificationsQuery = query(
        collection(db, "previousCompanyVerifications"),
        where("applicationId", "==", appDoc.id)
      );
      const verificationsSnapshot = await getDocs(verificationsQuery);
      const previousCompanyVerifications = [];
      
      verificationsSnapshot.forEach((verificationDoc) => {
        const verificationData = verificationDoc.data();
        const formattedVerificationComments = (verificationData.comments || []).map(comment => ({
          ...comment,
          createdAt: comment.createdAt?.toDate?.()?.toISOString() || comment.createdAt || new Date().toISOString(),
          updatedAt: comment.updatedAt?.toDate?.()?.toISOString() || comment.updatedAt || null
        }));
        
        previousCompanyVerifications.push({
          id: verificationDoc.id,
          previousCompanyName: verificationData.previousCompanyName,
          previousCompanyEmail: verificationData.previousCompanyEmail,
          position: verificationData.position,
          duration: verificationData.duration,
          verified: verificationData.verified || false,
          verifiedBy: verificationData.verifiedBy || null,
          verifiedAt: verificationData.verifiedAt?.toDate?.()?.toISOString() || null,
          comments: formattedVerificationComments,
          resumeUrl: verificationData.resumeUrl || "",
          resumeText: verificationData.resumeText || ""
        });
      });
      
      applications.push({
        id: appDoc.id,
        jobId: data.jobId,
        jobTitle: data.jobTitle,
        applicantName: data.applicantName,
        applicantEmail: data.applicantEmail,
        companyName: data.companyName,
        parsedResume: data.parsedResume || null, // Include parsed resume data
        comments: formattedComments, // Include formatted comments array
        verified: data.verified || false, // Include verification status
        verifiedAt: data.verifiedAt?.toDate?.()?.toISOString() || null,
        status: data.status || "pending",
        appliedDate: data.appliedDate?.toDate?.()?.toISOString() || data.appliedDate || new Date().toISOString(),
        previousCompanyVerifications: previousCompanyVerifications // Include previous company verifications
      });
    }

    // Sort by applied date (newest first)
    applications.sort((a, b) => new Date(b.appliedDate) - new Date(a.appliedDate));

    res.status(200).json({
      success: true,
      applicantEmail: applicantEmail,
      count: applications.length,
      applications
    });
  } catch (error) {
    console.error("Error fetching user applications:", error);
    res.status(500).json({
      error: "Failed to fetch applications",
      message: error.message
    });
  }
});

// POST /api/applications/:applicationId/verify - Mark application as verified
router.post("/:applicationId/verify", async (req, res) => {
  try {
    const { applicationId } = req.params;
    const { companyEmail, userEmail } = req.body;

    if (!companyEmail && !userEmail) {
      return res.status(400).json({
        error: "Company email or user email is required for authorization"
      });
    }

    // Get the application
    const applicationDoc = await getDoc(doc(db, "applications", applicationId));
    if (!applicationDoc.exists()) {
      return res.status(404).json({
        error: "Application not found"
      });
    }

    const applicationData = applicationDoc.data();

    // Get the job to verify authorization
    const jobDoc = await getDoc(doc(db, "jobs", applicationData.jobId));
    if (!jobDoc.exists()) {
      return res.status(404).json({
        error: "Job not found"
      });
    }

    const jobData = jobDoc.data();
    const authEmail = companyEmail || userEmail;

    // Authorization check - check email match
    let isAuthorized = false;
    if (authEmail && jobData.postedByEmail && authEmail.toLowerCase() === jobData.postedByEmail.toLowerCase()) {
      isAuthorized = true;
    }

    // If userEmail provided, also check if user's registered company name matches job's company name
    if (!isAuthorized && userEmail) {
      const userCompanyName = await getUserCompanyName(userEmail);
      if (userCompanyName && jobData.companyName && 
          userCompanyName.toLowerCase() === jobData.companyName.toLowerCase()) {
        isAuthorized = true;
      }
    }

    if (!isAuthorized) {
      return res.status(403).json({
        error: "Unauthorized: You can only verify applications for jobs from your company"
      });
    }

    // Update application with verification status
    await updateDoc(doc(db, "applications", applicationId), {
      verified: true,
      verifiedAt: Timestamp.now(),
      verifiedBy: authEmail,
      updatedAt: Timestamp.now()
    });

    res.status(200).json({
      success: true,
      message: "Application verified successfully",
      applicationId: applicationId,
      applicantEmail: applicationData.applicantEmail,
      applicantName: applicationData.applicantName,
      verified: true,
      verifiedBy: authEmail,
      verifiedAt: Timestamp.now().toDate().toISOString()
    });
  } catch (error) {
    console.error("Error verifying application:", error);
    res.status(500).json({
      error: "Failed to verify application",
      message: error.message
    });
  }
});

// POST /api/applications/:applicationId/comments - Add comment to application
router.post("/:applicationId/comments", async (req, res) => {
  try {
    const { applicationId } = req.params;
    const { text, addedByEmail, addedBy, companyEmail, userEmail } = req.body;

    if (!text || !addedByEmail || (!companyEmail && !userEmail)) {
      return res.status(400).json({
        error: "Missing required fields",
        required: ["text", "addedByEmail", "companyEmail or userEmail"]
      });
    }

    // Get the application
    const applicationDoc = await getDoc(doc(db, "applications", applicationId));
    if (!applicationDoc.exists()) {
      return res.status(404).json({
        error: "Application not found"
      });
    }

    const applicationData = applicationDoc.data();

    // Get the job to verify authorization
    const jobDoc = await getDoc(doc(db, "jobs", applicationData.jobId));
    if (!jobDoc.exists()) {
      return res.status(404).json({
        error: "Job not found"
      });
    }

    const jobData = jobDoc.data();
    const authEmail = companyEmail || userEmail;

    // Authorization check - check email match
    let isAuthorized = false;
    if (authEmail && jobData.postedByEmail && authEmail.toLowerCase() === jobData.postedByEmail.toLowerCase()) {
      isAuthorized = true;
    }

    // If userEmail provided, also check if user's registered company name matches job's company name
    if (!isAuthorized && userEmail) {
      const userCompanyName = await getUserCompanyName(userEmail);
      if (userCompanyName && jobData.companyName && 
          userCompanyName.toLowerCase() === jobData.companyName.toLowerCase()) {
        isAuthorized = true;
      }
    }

    if (!isAuthorized) {
      return res.status(403).json({
        error: "Unauthorized: You can only add comments to applications for jobs from your company"
      });
    }

    // Create comment object
    const newComment = {
      id: Date.now().toString(), // Simple ID generation
      comment: comment.trim(),
      addedByEmail: addedByEmail.toLowerCase().trim(),
      addedBy: addedBy || "Anonymous",
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    };

    // Add comment to application (using arrayUnion to append to comments array)
    await updateDoc(doc(db, "applications", applicationId), {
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
      applicationId: applicationId,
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

// PATCH /api/applications/:applicationId/status - Update application status (for companies)
router.patch("/:applicationId/status", async (req, res) => {
  try {
    const { applicationId } = req.params;
    const { status, companyEmail, userEmail } = req.body;

    if (!status || (!companyEmail && !userEmail)) {
      return res.status(400).json({
        error: "Missing required fields",
        required: ["status", "companyEmail or userEmail"]
      });
    }

    const validStatuses = ["pending", "reviewed", "accepted", "rejected"];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({
        error: "Invalid status",
        validStatuses
      });
    }

    // Get the application
    const applicationDoc = await getDoc(doc(db, "applications", applicationId));
    if (!applicationDoc.exists()) {
      return res.status(404).json({
        error: "Application not found"
      });
    }

    const applicationData = applicationDoc.data();

    // Get the job to verify authorization
    const jobDoc = await getDoc(doc(db, "jobs", applicationData.jobId));
    if (!jobDoc.exists()) {
      return res.status(404).json({
        error: "Job not found"
      });
    }

    const jobData = jobDoc.data();
    const authEmail = companyEmail || userEmail;

    // Authorization check - check email match
    let isAuthorized = false;
    if (authEmail && jobData.postedByEmail && authEmail.toLowerCase() === jobData.postedByEmail.toLowerCase()) {
      isAuthorized = true;
    }

    // If userEmail provided, also check if user's registered company name matches job's company name
    if (!isAuthorized && userEmail) {
      const userCompanyName = await getUserCompanyName(userEmail);
      if (userCompanyName && jobData.companyName && 
          userCompanyName.toLowerCase() === jobData.companyName.toLowerCase()) {
        isAuthorized = true;
      }
    }

    if (!isAuthorized) {
      return res.status(403).json({
        error: "Unauthorized: You can only update status for applications for jobs from your company"
      });
    }

    // Update application status
    await updateDoc(doc(db, "applications", applicationId), {
      status: status,
      updatedAt: Timestamp.now()
    });

    res.status(200).json({
      success: true,
      message: "Application status updated successfully",
      applicationId: applicationId,
      status: status
    });
  } catch (error) {
    console.error("Error updating application status:", error);
    res.status(500).json({
      error: "Failed to update application status",
      message: error.message
    });
  }
});

export default router;
