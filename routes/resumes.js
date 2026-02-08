import express from "express";
import { admin } from "../config/firebaseAdmin.js";
import { db } from "../config/firebase.js";
import { collection, query, where, getDocs, addDoc, Timestamp, setDoc, doc, updateDoc } from "firebase/firestore";
import { parseResume, parsePdfBuffer } from "../services/resumeParser.js";
import multer from "multer";
import dotenv from "dotenv";

dotenv.config();

const router = express.Router();

// Configure multer for file uploads (memory storage - we'll upload to Firebase)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB limit
  },
  fileFilter: (req, file, cb) => {
    // Accept common resume file types
    const allowedTypes = [
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/plain',
      'text/html'
    ];
    
    if (allowedTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only PDF, DOC, DOCX, TXT, and HTML files are allowed.'), false);
    }
  }
});

// POST /api/resumes/upload - Upload resume file to Firebase Storage
router.post("/upload", upload.single('resume'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        error: "No file uploaded",
        message: "Please provide a resume file"
      });
    }

    // Check if Firebase Admin is initialized
    if (!admin) {
      return res.status(500).json({
        error: "Firebase Admin SDK is not initialized",
        message: "Please configure Firebase Admin credentials. See FIREBASE-STORAGE-SETUP.md"
      });
    }

    const file = req.file;
    const { applicantEmail } = req.body; // Optional: to organize files by user

    // Generate unique filename: timestamp_filename
    const timestamp = Date.now();
    const originalFileName = file.originalname; // Keep original filename for response
    // Sanitize filename for storage (only for the storage path, keep original in metadata)
    const sanitizedFileName = originalFileName.replace(/[^a-zA-Z0-9.-]/g, '_');
    
    // Build storage path - use sanitized filename for storage path
    const storageFileName = applicantEmail 
      ? `resumes/${applicantEmail.replace(/[^a-zA-Z0-9]/g, '_')}/${timestamp}_${sanitizedFileName}`
      : `resumes/${timestamp}_${sanitizedFileName}`;

    // Get Firebase Storage bucket
    const bucket = admin.storage().bucket();

    // Create file reference
    const fileRef = bucket.file(storageFileName);

    // Upload file to Firebase Storage
    await fileRef.save(file.buffer, {
      metadata: {
        contentType: file.mimetype,
        metadata: {
          originalName: originalFileName, // Store original filename in metadata
          sanitizedFileName: sanitizedFileName, // Also store sanitized version
          uploadedAt: new Date().toISOString(),
          applicantEmail: applicantEmail || null
        }
      }
    });

    console.log(`[RESUME UPLOAD] File uploaded successfully:`);
    console.log(`  - Original filename: ${originalFileName}`);
    console.log(`  - Storage path: ${storageFileName}`);
    console.log(`  - Applicant email: ${applicantEmail || 'none'}`);

    // Try to make file publicly accessible (may fail if permissions don't allow)
    let downloadURL;
    try {
      await fileRef.makePublic();
      downloadURL = `https://storage.googleapis.com/${bucket.name}/${storageFileName}`;
    } catch (publicError) {
      // If making public fails, generate a signed URL (valid for 1 year)
      console.warn("[RESUME UPLOAD] Could not make file public, generating signed URL:", publicError.message);
      try {
        const [url] = await fileRef.getSignedUrl({
          action: 'read',
          expires: Date.now() + 365 * 24 * 60 * 60 * 1000 // 1 year
        });
        downloadURL = url;
      } catch (signedUrlError) {
        // Fallback: construct URL (may not work if bucket is private)
        downloadURL = `https://storage.googleapis.com/${bucket.name}/${storageFileName}`;
        console.warn("[RESUME UPLOAD] Could not generate signed URL, using public URL:", signedUrlError.message);
      }
    }

    // Try to extract text from the file for parsing
    let resumeText = "";
    try {
      if (file.mimetype === 'text/plain' || file.mimetype === 'text/html') {
        resumeText = file.buffer.toString('utf-8');
      } else if (file.mimetype === 'application/pdf') {
        // Parse PDF using pdf-parse library
        resumeText = await parsePdfBuffer(file.buffer);
        console.log(`[RESUME UPLOAD] Extracted ${resumeText.length} characters from PDF`);
      } else {
        // For DOC/DOCX, we'll need special parsing
        resumeText = ""; // DOC parsing requires additional library
      }
    } catch (error) {
      console.warn("[RESUME UPLOAD] Could not extract text from file:", error.message);
    }

    // Parse resume if text is available
    let parsedResume = null;
    if (resumeText && resumeText.trim().length > 0) {
      try {
        parsedResume = await parseResume(resumeText);
        console.log(`[RESUME UPLOAD] Parsed resume: ${parsedResume.companies?.length || 0} companies found`);
        
        // Store parsed resume data in Firestore for later use
        // Use storageFileName as the key to link with applications
        try {
          const resumeMetadataData = {
            fileName: originalFileName,
            storageFileName: storageFileName,
            downloadURL: downloadURL,
            resumeText: resumeText,
            parsedResume: parsedResume,
            parsedAt: Timestamp.now(),
            applicantEmail: applicantEmail || null,
            fileSize: file.size,
            mimeType: file.mimetype,
            uploadedAt: Timestamp.now(),
            updatedAt: Timestamp.now()
          };
          
          // Use storageFileName as document ID for easy lookup
          // Replace slashes with underscores for Firestore document ID
          const docId = storageFileName.replace(/\//g, '_').replace(/[^a-zA-Z0-9_]/g, '_');
          await setDoc(doc(db, "resumeMetadata", docId), resumeMetadataData);
          console.log(`[RESUME UPLOAD] Stored parsed resume metadata with ID: ${docId}`);
        } catch (metadataError) {
          console.warn("[RESUME UPLOAD] Could not store resume metadata:", metadataError.message);
          // Continue even if metadata storage fails
        }
      } catch (error) {
        console.warn("[RESUME UPLOAD] Could not parse resume:", error.message);
      }
    }

    res.status(200).json({
      success: true,
      message: "Resume uploaded successfully",
      resume: {
        fileName: originalFileName, // Return ORIGINAL filename (not sanitized) for frontend to store
        storageFileName: storageFileName, // Full path in Firebase Storage (use this for retrieval)
        downloadURL: downloadURL, // Direct download URL from Firebase Storage
        fileSize: file.size,
        mimeType: file.mimetype,
        resumeText: resumeText || null, // Text content if extracted
        parsedResume: parsedResume, // Parsed data if available
        uploadedAt: new Date().toISOString()
      }
    });
  } catch (error) {
    console.error("Error uploading resume:", error);
    res.status(500).json({
      error: "Failed to upload resume",
      message: error.message
    });
  }
});

// Note: Express 5 doesn't support wildcard routes easily
// We'll handle file paths through the :fileName route instead
// Frontend should use the downloadURL directly from upload response

// GET /api/resumes/:fileName - Get resume file info by filename from Firebase Storage
// Supports both simple filenames and full paths (with slashes encoded)
router.get("/:fileName", async (req, res) => {
  try {
    // Check if Firebase Admin is initialized
    if (!admin) {
      return res.status(500).json({
        error: "Firebase Admin SDK is not initialized",
        message: "Please configure Firebase Admin credentials. See FIREBASE-STORAGE-SETUP.md"
      });
    }

    let fileName = decodeURIComponent(req.params.fileName); // Decode URL-encoded filenames
    const { download, filePath, userEmail } = req.query; // Allow filePath and userEmail as query params

    // Decode userEmail if provided
    const decodedUserEmail = userEmail ? decodeURIComponent(userEmail) : null;

    // If filePath is provided in query, use it (for paths with slashes)
    // Also decode filePath if provided
    let searchPath = filePath ? decodeURIComponent(filePath) : fileName;

    if (!searchPath || searchPath === 'undefined' || searchPath === 'null') {
      return res.status(400).json({
        error: "Invalid file name",
        message: "File name is required"
      });
    }

    // First, check if this filename exists in the applications collection
    // Files are stored as: resumes/{timestamp}_{filename}
    // But resumeFileName might be different from the actual stored filename
    let foundResumeFileName = null;
    let foundStorageFileName = null;
    let applicantEmail = decodedUserEmail || null;
    
    try {
      console.log(`[RESUME] Checking applications collection for resumeFileName: ${searchPath}${decodedUserEmail ? `, userEmail: ${decodedUserEmail}` : ''}`);
      
      // Try to find by resumeFileName first (exact match)
      let applicationsQuery = query(
        collection(db, "applications"),
        where("resumeFileName", "==", searchPath)
      );
      let applicationsSnapshot = await getDocs(applicationsQuery);
      
      // If userEmail is provided and no match found, also search by applicantEmail
      if (applicationsSnapshot.empty && decodedUserEmail) {
        console.log(`[RESUME] No match by resumeFileName, searching by applicantEmail: ${decodedUserEmail}`);
        applicationsQuery = query(
          collection(db, "applications"),
          where("applicantEmail", "==", decodedUserEmail.toLowerCase().trim())
        );
        applicationsSnapshot = await getDocs(applicationsQuery);
        
        // Find the one with matching resumeFileName (exact or partial match)
        if (!applicationsSnapshot.empty) {
          for (const doc of applicationsSnapshot.docs) {
            const appData = doc.data();
            // Check if resumeFileName matches (exact or contains the search path)
            if (appData.resumeFileName === searchPath || 
                appData.resumeFileName?.includes(searchPath) ||
                searchPath.includes(appData.resumeFileName)) {
              foundResumeFileName = appData.resumeFileName || searchPath;
              foundStorageFileName = appData.storageFileName || null; // If stored
              applicantEmail = appData.applicantEmail || decodedUserEmail;
              console.log(`[RESUME] Found matching application by email with resumeFileName: ${foundResumeFileName}, storageFileName: ${foundStorageFileName}`);
              break;
            }
          }
        }
      }
      
      if (!applicationsSnapshot.empty && !foundResumeFileName) {
        // Found matching application - use the resumeFileName from it
        const appData = applicationsSnapshot.docs[0].data();
        foundResumeFileName = appData.resumeFileName || searchPath;
        foundStorageFileName = appData.storageFileName || null;
        applicantEmail = appData.applicantEmail || decodedUserEmail || null;
        console.log(`[RESUME] Found matching application with resumeFileName: ${foundResumeFileName}, storageFileName: ${foundStorageFileName}, applicantEmail: ${applicantEmail}`);
      }
      
      // If we found a storageFileName, use it directly
      if (foundStorageFileName) {
        searchPath = foundStorageFileName;
        console.log(`[RESUME] Using storageFileName from application: ${searchPath}`);
      } else if (foundResumeFileName) {
        // Use resumeFileName but we'll need to search for it with timestamp prefix
        searchPath = foundResumeFileName;
      }
    } catch (error) {
      console.warn(`[RESUME] Could not query applications collection:`, error.message);
      // Continue with original searchPath
    }

    const bucket = admin.storage().bucket();
    
    // Build search paths - prioritize exact matches first
    // Files are stored as: resumes/{timestamp}_{filename}
    const searchPaths = [];
    
    // If it's already a full path (like "resumes/1234567890_filename.pdf"), try it first
    if (searchPath.includes('/') && searchPath.startsWith('resumes/')) {
      searchPaths.push(searchPath);
    } else {
      // For simple filenames, files are stored as: resumes/{timestamp}_{filename}
      // We'll search for files ending with the filename (handles timestamp prefix)
      searchPaths.push(`resumes/${searchPath}`); // Try direct match first
    }
    
    // Also try as-is (in case it's a full path without leading slash)
    if (!searchPaths.includes(searchPath)) {
      searchPaths.push(searchPath);
    }

    // If fileName doesn't include path, search in user-specific folders
    // This is more efficient - only search if we haven't found it yet
    let fileRef = null;
    let foundPath = null;

    // First, try the direct paths
    for (const path of searchPaths) {
      try {
        fileRef = bucket.file(path);
        const [exists] = await fileRef.exists();
        if (exists) {
          foundPath = path;
          console.log(`[RESUME] Found file at: ${foundPath}`);
          break;
        }
      } catch (error) {
        // Continue to next path
        continue;
      }
    }

    // If not found and it's a simple filename, search for files with timestamp prefix
    // Files are stored as: resumes/{timestamp}_{filename}
    // Example: resumes/1770480957085_Harini_S_Resume.pdf
    if ((!fileRef || !foundPath) && !searchPath.startsWith('resumes/')) {
      try {
        console.log(`[RESUME] Searching for file with pattern: resumes/*_${searchPath}`);
        
        // Search all files in resumes/ folder
        const [files] = await bucket.getFiles({ prefix: 'resumes/' });
        for (const file of files) {
          // Check multiple patterns:
          // 1. Exact match: resumes/{filename}
          // 2. With timestamp: resumes/{timestamp}_{filename}
          // 3. Ends with filename (handles variations)
          const fileName = file.name;
          const fileNameWithoutPrefix = fileName.replace(/^resumes\//, '');
          
          // Check if it matches the search path (exact or with timestamp prefix)
          if (fileName === `resumes/${searchPath}` ||
              fileNameWithoutPrefix.endsWith(`_${searchPath}`) ||
              fileNameWithoutPrefix === searchPath ||
              // Handle cases where resumeFileName differs from stored filename
              // e.g., searching for "Harini_S_Resume (1) (1).pdf" but stored as "Harini_S_Resume.pdf"
              (searchPath.includes(fileNameWithoutPrefix.split('_').pop() || '') && 
               fileNameWithoutPrefix.match(/^\d+_/))) {
            fileRef = bucket.file(fileName);
            const [exists] = await fileRef.exists();
            if (exists) {
              foundPath = fileName;
              console.log(`[RESUME] Found file in search at: ${foundPath}`);
              break;
            }
          }
        }
        
        // If still not found, try fuzzy matching (filename contains search path or vice versa)
        if (!fileRef || !foundPath) {
          console.log(`[RESUME] Trying fuzzy match for: ${searchPath}`);
          const searchBaseName = searchPath.replace(/\s*\([0-9]+\)\s*/g, '').replace(/\.pdf$/i, '');
          
          for (const file of files) {
            const fileName = file.name;
            const fileNameWithoutPrefix = fileName.replace(/^resumes\/\d+_/, '').replace(/\.pdf$/i, '');
            const storedBaseName = fileNameWithoutPrefix.replace(/\s*\([0-9]+\)\s*/g, '');
            
            // Check if base names match (ignoring "(1)" variations)
            if (storedBaseName.toLowerCase() === searchBaseName.toLowerCase() ||
                fileNameWithoutPrefix.toLowerCase().includes(searchBaseName.toLowerCase()) ||
                searchBaseName.toLowerCase().includes(storedBaseName.toLowerCase())) {
              fileRef = bucket.file(fileName);
              const [exists] = await fileRef.exists();
              if (exists) {
                foundPath = fileName;
                console.log(`[RESUME] Found file via fuzzy match at: ${foundPath}`);
                break;
              }
            }
          }
        }
      } catch (error) {
        console.warn("[RESUME] Could not search for file:", error.message);
      }
    }

    if (!fileRef || !foundPath) {
      console.warn(`[RESUME] File not found: ${searchPath}`);
      return res.status(404).json({
        error: "Resume file not found",
        fileName: fileName,
        filePath: searchPath,
        message: `Could not find resume file: ${searchPath}`,
        searchedPaths: searchPaths
      });
    }

    try {
      // Get file metadata
      const [metadata] = await fileRef.getMetadata();
      
      // Get download URL - try public URL first, then signed URL
      let downloadURL;
      try {
        // Construct public URL
        const publicURL = `https://storage.googleapis.com/${bucket.name}/${foundPath}`;
        
        // Test if publicly accessible (with timeout)
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000); // 5 second timeout
        
        try {
          const testResponse = await fetch(publicURL, { 
            method: 'HEAD',
            signal: controller.signal
          });
          clearTimeout(timeoutId);
          
          if (testResponse.ok) {
            downloadURL = publicURL;
            console.log(`[RESUME] Using public URL for: ${foundPath}`);
          } else {
            throw new Error('Not publicly accessible');
          }
        } catch (fetchError) {
          clearTimeout(timeoutId);
          throw new Error('Not publicly accessible');
        }
      } catch (error) {
        // If not public, generate signed URL (valid for 1 year for better UX)
        try {
          const [url] = await fileRef.getSignedUrl({
            action: 'read',
            expires: Date.now() + 365 * 24 * 60 * 60 * 1000 // 1 year
          });
          downloadURL = url;
          console.log(`[RESUME] Generated signed URL for: ${foundPath}`);
        } catch (signedUrlError) {
          console.error(`[RESUME] Failed to generate signed URL:`, signedUrlError.message);
          // Fallback to public URL even if it might not work
          downloadURL = `https://storage.googleapis.com/${bucket.name}/${foundPath}`;
        }
      }

      // If download=true, redirect to download URL
      if (download === "true") {
        return res.redirect(downloadURL);
      }

      // Otherwise return file info
      res.status(200).json({
        success: true,
        fileName: fileName,
        filePath: foundPath,
        downloadURL: downloadURL,
        fileSize: parseInt(metadata.size || 0),
        contentType: metadata.contentType || 'application/octet-stream',
        downloadUrl: downloadURL, // Return direct download URL (alias for compatibility)
        uploadedAt: metadata.metadata?.uploadedAt || metadata.timeCreated || null,
        originalName: metadata.metadata?.originalName || fileName
      });
    } catch (error) {
      console.error(`[RESUME] Error fetching file metadata for ${foundPath}:`, error);
      return res.status(500).json({
        error: "Failed to fetch file metadata",
        message: error.message
      });
    }
  } catch (error) {
    console.error("[RESUME] Error fetching resume:", error);
    res.status(500).json({
      error: "Failed to fetch resume",
      message: error.message
    });
  }
});

// GET /api/resumes/:fileName/content - Get resume text content from Firebase Storage
router.get("/:fileName/content", async (req, res) => {
  try {
    // Check if Firebase Admin is initialized
    if (!admin) {
      return res.status(500).json({
        error: "Firebase Admin SDK is not initialized",
        message: "Please configure Firebase Admin credentials. See FIREBASE-STORAGE-SETUP.md"
      });
    }

    const { fileName } = req.params;
    const { filePath, userEmail } = req.query; // Allow filePath and userEmail as query params

    // Decode URL-encoded filenames
    const decodedFileName = decodeURIComponent(fileName);
    const decodedUserEmail = userEmail ? decodeURIComponent(userEmail) : null;
    
    // If filePath is provided in query, use it (for paths with slashes)
    // Also decode filePath if provided
    let searchPath = filePath ? decodeURIComponent(filePath) : decodedFileName;

    if (!searchPath || searchPath === 'undefined' || searchPath === 'null') {
      return res.status(400).json({
        error: "Invalid file name",
        message: "File name is required"
      });
    }

    // First, check if this filename exists in the applications collection
    // Files are stored as: resumes/{timestamp}_{filename}
    let foundResumeFileName = null;
    let foundStorageFileName = null;
    let applicantEmail = decodedUserEmail || null;
    
    try {
      console.log(`[RESUME CONTENT] Checking applications collection for resumeFileName: ${searchPath}${decodedUserEmail ? `, userEmail: ${decodedUserEmail}` : ''}`);
      
      // Try to find by resumeFileName first (exact match)
      let applicationsQuery = query(
        collection(db, "applications"),
        where("resumeFileName", "==", searchPath)
      );
      let applicationsSnapshot = await getDocs(applicationsQuery);
      
      // If userEmail is provided and no match found, also search by applicantEmail
      if (applicationsSnapshot.empty && decodedUserEmail) {
        console.log(`[RESUME CONTENT] No match by resumeFileName, searching by applicantEmail: ${decodedUserEmail}`);
        applicationsQuery = query(
          collection(db, "applications"),
          where("applicantEmail", "==", decodedUserEmail.toLowerCase().trim())
        );
        applicationsSnapshot = await getDocs(applicationsQuery);
        
        // Find the one with matching resumeFileName (exact or partial match)
        if (!applicationsSnapshot.empty) {
          for (const doc of applicationsSnapshot.docs) {
            const appData = doc.data();
            if (appData.resumeFileName === searchPath || 
                appData.resumeFileName?.includes(searchPath) ||
                searchPath.includes(appData.resumeFileName)) {
              foundResumeFileName = appData.resumeFileName || searchPath;
              foundStorageFileName = appData.storageFileName || null;
              applicantEmail = appData.applicantEmail || decodedUserEmail;
              console.log(`[RESUME CONTENT] Found matching application by email with resumeFileName: ${foundResumeFileName}, storageFileName: ${foundStorageFileName}`);
              break;
            }
          }
        }
      }
      
      if (!applicationsSnapshot.empty && !foundResumeFileName) {
        const appData = applicationsSnapshot.docs[0].data();
        foundResumeFileName = appData.resumeFileName || searchPath;
        foundStorageFileName = appData.storageFileName || null;
        applicantEmail = appData.applicantEmail || decodedUserEmail || null;
        console.log(`[RESUME CONTENT] Found matching application with resumeFileName: ${foundResumeFileName}, storageFileName: ${foundStorageFileName}, applicantEmail: ${applicantEmail}`);
      }
      
      // If we found a storageFileName, use it directly
      if (foundStorageFileName) {
        searchPath = foundStorageFileName;
        console.log(`[RESUME CONTENT] Using storageFileName from application: ${searchPath}`);
      } else if (foundResumeFileName) {
        searchPath = foundResumeFileName;
      }
    } catch (error) {
      console.warn(`[RESUME CONTENT] Could not query applications collection:`, error.message);
    }

    const bucket = admin.storage().bucket();
    
    // Build search paths - same logic as the main endpoint
    // Files are stored as: resumes/{timestamp}_{filename}
    const searchPaths = [];
    
    // If it's already a full path (like "resumes/1234567890_filename.pdf"), try it first
    if (searchPath.includes('/') && searchPath.startsWith('resumes/')) {
      searchPaths.push(searchPath);
    } else {
      // For simple filenames, files are stored as: resumes/{timestamp}_{filename}
      searchPaths.push(`resumes/${searchPath}`); // Try direct match first
    }
    
    if (!searchPaths.includes(searchPath)) {
      searchPaths.push(searchPath);
    }

    let fileRef = null;
    let foundPath = null;

    // Try direct paths first
    for (const path of searchPaths) {
      try {
        fileRef = bucket.file(path);
        const [exists] = await fileRef.exists();
        if (exists) {
          foundPath = path;
          console.log(`[RESUME CONTENT] Found file at: ${foundPath}`);
          break;
        }
      } catch (error) {
        continue;
      }
    }

    // If not found and it's a simple filename, search for files with timestamp prefix
    // Files are stored as: resumes/{timestamp}_{filename}
    if ((!fileRef || !foundPath) && !searchPath.startsWith('resumes/')) {
      try {
        console.log(`[RESUME CONTENT] Searching for file with pattern: resumes/*_${searchPath}`);
        
        // Search all files in resumes/ folder
        const [files] = await bucket.getFiles({ prefix: 'resumes/' });
        for (const file of files) {
          const fileName = file.name;
          const fileNameWithoutPrefix = fileName.replace(/^resumes\//, '');
          
          // Check if it matches the search path (exact or with timestamp prefix)
          if (fileName === `resumes/${searchPath}` ||
              fileNameWithoutPrefix.endsWith(`_${searchPath}`) ||
              fileNameWithoutPrefix === searchPath ||
              (searchPath.includes(fileNameWithoutPrefix.split('_').pop() || '') && 
               fileNameWithoutPrefix.match(/^\d+_/))) {
            fileRef = bucket.file(fileName);
            const [exists] = await fileRef.exists();
            if (exists) {
              foundPath = fileName;
              console.log(`[RESUME CONTENT] Found file in search at: ${foundPath}`);
              break;
            }
          }
        }
        
        // If still not found, try fuzzy matching (filename contains search path or vice versa)
        if (!fileRef || !foundPath) {
          console.log(`[RESUME CONTENT] Trying fuzzy match for: ${searchPath}`);
          const searchBaseName = searchPath.replace(/\s*\([0-9]+\)\s*/g, '').replace(/\.pdf$/i, '');
          
          for (const file of files) {
            const fileName = file.name;
            const fileNameWithoutPrefix = fileName.replace(/^resumes\/\d+_/, '').replace(/\.pdf$/i, '');
            const storedBaseName = fileNameWithoutPrefix.replace(/\s*\([0-9]+\)\s*/g, '');
            
            // Check if base names match (ignoring "(1)" variations)
            if (storedBaseName.toLowerCase() === searchBaseName.toLowerCase() ||
                fileNameWithoutPrefix.toLowerCase().includes(searchBaseName.toLowerCase()) ||
                searchBaseName.toLowerCase().includes(storedBaseName.toLowerCase())) {
              fileRef = bucket.file(fileName);
              const [exists] = await fileRef.exists();
              if (exists) {
                foundPath = fileName;
                console.log(`[RESUME CONTENT] Found file via fuzzy match at: ${foundPath}`);
                break;
              }
            }
          }
        }
      } catch (error) {
        console.warn("[RESUME CONTENT] Could not search for file:", error.message);
      }
    }

    if (!fileRef || !foundPath) {
      console.warn(`[RESUME CONTENT] File not found: ${searchPath}`);
      return res.status(404).json({
        error: "Resume file not found",
        fileName: fileName,
        filePath: searchPath,
        message: `Could not find resume file: ${searchPath}`
      });
    }

    try {
      // Get file metadata first to check content type
      const [metadata] = await fileRef.getMetadata();
      const contentType = metadata.contentType || 'application/octet-stream';
      
      // Download file content
      const [buffer] = await fileRef.download();
      
      // Only extract text for text-based files
      let resumeText = "";
      if (contentType.includes('text/') || contentType.includes('application/json')) {
        resumeText = buffer.toString('utf-8');
      } else if (contentType === 'application/pdf') {
        // Parse PDF using pdf-parse library
        try {
          resumeText = await parsePdfBuffer(buffer);
          console.log(`[RESUME CONTENT] Extracted ${resumeText.length} characters from PDF`);
        } catch (error) {
          console.warn(`[RESUME CONTENT] Could not parse PDF:`, error.message);
          resumeText = "";
        }
      } else {
        // For binary files (DOC, DOCX), we can't extract text easily
        console.warn(`[RESUME CONTENT] Binary file detected (${contentType}) - text extraction not implemented`);
        resumeText = "";
      }
      
      // Get download URL
      let downloadURL;
      try {
        const publicURL = `https://storage.googleapis.com/${bucket.name}/${foundPath}`;
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);
        
        try {
          const testResponse = await fetch(publicURL, { 
            method: 'HEAD',
            signal: controller.signal
          });
          clearTimeout(timeoutId);
          
          if (testResponse.ok) {
            downloadURL = publicURL;
          } else {
            throw new Error('Not publicly accessible');
          }
        } catch (fetchError) {
          clearTimeout(timeoutId);
          throw new Error('Not publicly accessible');
        }
      } catch (error) {
        // Generate signed URL if not public
        try {
          const [url] = await fileRef.getSignedUrl({
            action: 'read',
            expires: Date.now() + 365 * 24 * 60 * 60 * 1000 // 1 year
          });
          downloadURL = url;
        } catch (signedUrlError) {
          downloadURL = `https://storage.googleapis.com/${bucket.name}/${foundPath}`;
        }
      }

      res.status(200).json({
        success: true,
        fileName: fileName,
        filePath: foundPath,
        resumeText: resumeText,
        downloadURL: downloadURL,
        contentType: contentType,
        fileSize: parseInt(metadata.size || 0),
        note: resumeText ? null : "Text extraction not available for this file type. Use downloadURL to access the file."
      });
    } catch (error) {
      console.error(`[RESUME CONTENT] Error reading file content for ${foundPath}:`, error);
      return res.status(500).json({
        error: "Failed to read file content",
        message: error.message
      });
    }
  } catch (error) {
    console.error("[RESUME CONTENT] Error fetching resume content:", error);
    res.status(500).json({
      error: "Failed to fetch resume content",
      message: error.message
    });
  }
});

// POST /api/resumes/:fileName/reparse - Re-parse an existing resume and update the application
router.post("/:fileName/reparse", async (req, res) => {
  try {
    const fileName = decodeURIComponent(req.params.fileName);
    const { userEmail } = req.query;
    const decodedUserEmail = userEmail ? decodeURIComponent(userEmail) : null;

    console.log(`[RESUME REPARSE] Request to re-parse resume: ${fileName}${decodedUserEmail ? ` for user: ${decodedUserEmail}` : ''}`);

    // Use the same search logic as GET /:fileName endpoint
    let searchPath = fileName;
    let foundResumeFileName = null;
    let foundStorageFileName = null;
    let applicantEmail = decodedUserEmail || null;
    let applicationDoc = null;
    
    try {
      console.log(`[RESUME REPARSE] Checking applications collection for resumeFileName: ${searchPath}${decodedUserEmail ? `, userEmail: ${decodedUserEmail}` : ''}`);
      
      // Try to find by resumeFileName first (exact match)
      let applicationsQuery = query(
        collection(db, "applications"),
        where("resumeFileName", "==", searchPath)
      );
      let applicationsSnapshot = await getDocs(applicationsQuery);
      
      // If userEmail is provided and no match found, also search by applicantEmail
      if (applicationsSnapshot.empty && decodedUserEmail) {
        console.log(`[RESUME REPARSE] No match by resumeFileName, searching by applicantEmail: ${decodedUserEmail}`);
        applicationsQuery = query(
          collection(db, "applications"),
          where("applicantEmail", "==", decodedUserEmail.toLowerCase().trim())
        );
        applicationsSnapshot = await getDocs(applicationsQuery);
        
        // Find the one with matching resumeFileName (exact or partial match)
        if (!applicationsSnapshot.empty) {
          for (const doc of applicationsSnapshot.docs) {
            const appData = doc.data();
            // Check if resumeFileName matches (exact or contains the search path)
            if (appData.resumeFileName === searchPath || 
                appData.resumeFileName?.includes(searchPath) ||
                searchPath.includes(appData.resumeFileName)) {
              foundResumeFileName = appData.resumeFileName || searchPath;
              foundStorageFileName = appData.storageFileName || null;
              applicantEmail = appData.applicantEmail || decodedUserEmail;
              applicationDoc = doc;
              console.log(`[RESUME REPARSE] Found matching application by email with resumeFileName: ${foundResumeFileName}, storageFileName: ${foundStorageFileName}`);
              break;
            }
          }
        }
      }
      
      if (!applicationsSnapshot.empty && !foundResumeFileName) {
        // Found matching application - use the resumeFileName from it
        applicationDoc = applicationsSnapshot.docs[0];
        const appData = applicationDoc.data();
        foundResumeFileName = appData.resumeFileName || searchPath;
        foundStorageFileName = appData.storageFileName || null;
        applicantEmail = appData.applicantEmail || decodedUserEmail || null;
        console.log(`[RESUME REPARSE] Found matching application with resumeFileName: ${foundResumeFileName}, storageFileName: ${foundStorageFileName}, applicantEmail: ${applicantEmail}`);
      }
      
      // If we found a storageFileName, use it directly
      if (foundStorageFileName) {
        searchPath = foundStorageFileName;
        console.log(`[RESUME REPARSE] Using storageFileName from application: ${searchPath}`);
      } else if (foundResumeFileName) {
        // Use resumeFileName but we'll need to search for it with timestamp prefix
        searchPath = foundResumeFileName;
      }
    } catch (error) {
      console.warn(`[RESUME REPARSE] Could not query applications collection:`, error.message);
      // Continue with original searchPath
    }

    const bucket = admin.storage().bucket();
    
    // Build search paths - prioritize exact matches first
    // Files are stored as: resumes/{timestamp}_{filename}
    const searchPaths = [];
    
    // If it's already a full path (like "resumes/1234567890_filename.pdf"), try it first
    if (searchPath.includes('/') && searchPath.startsWith('resumes/')) {
      searchPaths.push(searchPath);
    } else {
      // For simple filenames, files are stored as: resumes/{timestamp}_{filename}
      searchPaths.push(`resumes/${searchPath}`); // Try direct match first
    }
    
    // Also try as-is (in case it's a full path without leading slash)
    if (!searchPaths.includes(searchPath)) {
      searchPaths.push(searchPath);
    }

    // If fileName doesn't include path, search in user-specific folders
    let fileRef = null;
    let foundPath = null;

    // First, try the direct paths
    for (const path of searchPaths) {
      try {
        fileRef = bucket.file(path);
        const [exists] = await fileRef.exists();
        if (exists) {
          foundPath = path;
          console.log(`[RESUME REPARSE] Found file at: ${foundPath}`);
          break;
        }
      } catch (error) {
        continue;
      }
    }

    // If not found and it's a simple filename, search for files with timestamp prefix
    if ((!fileRef || !foundPath) && !searchPath.startsWith('resumes/')) {
      try {
        console.log(`[RESUME REPARSE] Searching for file with pattern: resumes/*_${searchPath}`);
        
        // Search all files in resumes/ folder
        const [files] = await bucket.getFiles({ prefix: 'resumes/' });
        for (const file of files) {
          const fileName = file.name;
          const fileNameWithoutPrefix = fileName.replace(/^resumes\//, '');
          
          // Check if it matches the search path (exact or with timestamp prefix)
          if (fileName === `resumes/${searchPath}` ||
              fileNameWithoutPrefix.endsWith(`_${searchPath}`) ||
              fileNameWithoutPrefix === searchPath ||
              (searchPath.includes(fileNameWithoutPrefix.split('_').pop() || '') && 
               fileNameWithoutPrefix.match(/^\d+_/))) {
            fileRef = bucket.file(fileName);
            const [exists] = await fileRef.exists();
            if (exists) {
              foundPath = fileName;
              console.log(`[RESUME REPARSE] Found file in search at: ${foundPath}`);
              break;
            }
          }
        }
        
        // If still not found, try fuzzy matching (filename contains search path or vice versa)
        if (!fileRef || !foundPath) {
          console.log(`[RESUME REPARSE] Trying fuzzy match for: ${searchPath}`);
          const searchBaseName = searchPath.replace(/\s*\([0-9]+\)\s*/g, '').replace(/\.pdf$/i, '');
          
          for (const file of files) {
            const fileName = file.name;
            const fileNameWithoutPrefix = fileName.replace(/^resumes\/\d+_/, '').replace(/\.pdf$/i, '');
            const storedBaseName = fileNameWithoutPrefix.replace(/\s*\([0-9]+\)\s*/g, '');
            
            // Check if base names match (ignoring "(1)" variations)
            if (storedBaseName.toLowerCase() === searchBaseName.toLowerCase() ||
                fileNameWithoutPrefix.toLowerCase().includes(searchBaseName.toLowerCase()) ||
                searchBaseName.toLowerCase().includes(storedBaseName.toLowerCase())) {
              fileRef = bucket.file(fileName);
              const [exists] = await fileRef.exists();
              if (exists) {
                foundPath = fileName;
                console.log(`[RESUME REPARSE] Found file via fuzzy match at: ${foundPath}`);
                break;
              }
            }
          }
        }
      } catch (error) {
        console.warn("[RESUME REPARSE] Could not search for file:", error.message);
      }
    }

    if (!fileRef || !foundPath) {
      console.warn(`[RESUME REPARSE] File not found: ${searchPath}`);
      return res.status(404).json({
        error: "Resume file not found",
        fileName: fileName,
        filePath: searchPath,
        message: `Could not find resume file: ${fileName}`,
        searchedPaths: searchPaths
      });
    }

    // Download and parse the PDF
    const [buffer] = await fileRef.download();
    const [metadata] = await fileRef.getMetadata();
    const contentType = metadata.contentType || 'application/pdf';

    let resumeText = "";
    if (contentType === 'application/pdf') {
      try {
        resumeText = await parsePdfBuffer(buffer);
        console.log(`[RESUME REPARSE] Extracted ${resumeText.length} characters from PDF`);
      } catch (pdfError) {
        return res.status(500).json({
          error: "Failed to parse PDF",
          message: pdfError.message
        });
      }
    } else if (contentType.includes('text/')) {
      resumeText = buffer.toString('utf-8');
    } else {
      return res.status(400).json({
        error: "Unsupported file type",
        message: `Cannot parse file type: ${contentType}`
      });
    }

    if (!resumeText || resumeText.trim().length === 0) {
      return res.status(400).json({
        error: "No text extracted",
        message: "Could not extract text from the resume file"
      });
    }

    // Parse with Gemini AI
    let parsedResume = null;
    try {
      parsedResume = await parseResume(resumeText);
      console.log(`[RESUME REPARSE] Parsed resume: ${parsedResume.companies?.length || 0} companies found`);
      console.log(`[RESUME REPARSE] Companies:`, parsedResume.companies?.map(c => `${c.company} - ${c.position}`).join(", "));
    } catch (parseError) {
      return res.status(500).json({
        error: "Failed to parse resume with Gemini AI",
        message: parseError.message
      });
    }

    // Generate download URL for the file
    let downloadURL = "";
    if (admin && foundPath) {
      try {
        const bucket = admin.storage().bucket();
        const publicURL = `https://storage.googleapis.com/${bucket.name}/${foundPath}`;
        const testResponse = await fetch(publicURL, { method: 'HEAD' });
        if (testResponse.ok) {
          downloadURL = publicURL;
        } else {
          const [url] = await fileRef.getSignedUrl({
            action: 'read',
            expires: Date.now() + 365 * 24 * 60 * 60 * 1000 // 1 year
          });
          downloadURL = url;
        }
      } catch (urlError) {
        try {
          const [url] = await fileRef.getSignedUrl({
            action: 'read',
            expires: Date.now() + 365 * 24 * 60 * 60 * 1000
          });
          downloadURL = url;
        } catch (signedUrlError) {
          const bucket = admin.storage().bucket();
          downloadURL = `https://storage.googleapis.com/${bucket.name}/${foundPath}`;
        }
      }
    }

    // Update resumeMetadata collection if storageFileName is available
    const storageFileNameToUse = foundStorageFileName || foundPath;
    if (storageFileNameToUse) {
      try {
        const docId = storageFileNameToUse.replace(/\//g, '_').replace(/[^a-zA-Z0-9_]/g, '_');
        await setDoc(doc(db, "resumeMetadata", docId), {
          fileName: fileName,
          storageFileName: storageFileNameToUse,
          downloadURL: downloadURL,
          resumeText: resumeText,
          parsedResume: parsedResume, // Store ALL companies (not filtered)
          parsedAt: Timestamp.now(),
          applicantEmail: applicantEmail || null,
          updatedAt: Timestamp.now()
        }, { merge: true }); // Use merge to update existing or create new
        console.log(`[RESUME REPARSE] Updated resumeMetadata document: ${docId} with ${parsedResume.companies?.length || 0} companies`);
      } catch (metadataError) {
        console.warn(`[RESUME REPARSE] Could not update resumeMetadata:`, metadataError.message);
      }
    }

    // Update the application document if found
    let updatedApplication = null;
    if (applicationDoc) {
      try {
        // Use updateDoc from Firestore client SDK (not Admin SDK)
        await updateDoc(doc(db, "applications", applicationDoc.id), {
          resumeText: resumeText,
          parsedResume: parsedResume, // Store ALL companies (not filtered)
          updatedAt: Timestamp.now()
        });
        updatedApplication = {
          id: applicationDoc.id,
          resumeText: resumeText.substring(0, 200) + "...", // Preview
          parsedResume: parsedResume // Full parsed resume with all companies
        };
        console.log(`[RESUME REPARSE] Updated application document: ${applicationDoc.id} with ${parsedResume.companies?.length || 0} companies`);
      } catch (updateError) {
        console.error(`[RESUME REPARSE] Could not update application document:`, updateError.message);
        console.error(`[RESUME REPARSE] Error details:`, updateError);
      }
    }

    res.status(200).json({
      success: true,
      message: "Resume re-parsed successfully",
      fileName: fileName,
      filePath: foundPath,
      parsedResume: parsedResume,
      applicationUpdated: updatedApplication !== null,
      application: updatedApplication
    });
  } catch (error) {
    console.error("[RESUME REPARSE] Error re-parsing resume:", error);
    res.status(500).json({
      error: "Failed to re-parse resume",
      message: error.message
    });
  }
});

export default router;
