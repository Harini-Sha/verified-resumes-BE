import express from "express";
import { db } from "../config/firebase.js";
import { collection, addDoc, getDocs, getDoc, doc, query, orderBy, Timestamp } from "firebase/firestore";

const router = express.Router();

// POST /api/jobs - Create a new job posting
router.post("/", async (req, res) => {
  try {
    const {
      companyName,
      role,
      aboutJob,
      companyOverview,
      jobDescription,
      preferredQualifications,
      minimumQualifications,
      postedBy,
      postedByEmail
    } = req.body;

    // Validate required fields
    if (!companyName || !role || !aboutJob || !companyOverview || !jobDescription || !minimumQualifications) {
      return res.status(400).json({
        error: "Missing required fields",
        required: ["companyName", "role", "aboutJob", "companyOverview", "jobDescription", "minimumQualifications"]
      });
    }

    // Create job document
    const jobData = {
      companyName: companyName.trim(),
      role: role.trim(),
      aboutJob: aboutJob.trim(),
      companyOverview: companyOverview.trim(),
      jobDescription: jobDescription.trim(),
      preferredQualifications: preferredQualifications?.trim() || "",
      minimumQualifications: minimumQualifications.trim(),
      company: companyName.trim(),
      location: req.body.location || "Not specified",
      type: req.body.type || "Full-time",
      postedBy: postedBy || "Anonymous",
      postedByEmail: postedByEmail || "",
      postedDate: Timestamp.now(),
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    };

    // Add to Firestore
    const docRef = await addDoc(collection(db, "jobs"), jobData);

    res.status(201).json({
      success: true,
      message: "Job posted successfully! It will be visible to all users.",
      jobId: docRef.id,
      job: {
        id: docRef.id,
        ...jobData,
        postedDate: jobData.postedDate.toDate().toISOString()
      }
    });
  } catch (error) {
    console.error("Error creating job:", error);
    res.status(500).json({
      error: "Failed to create job posting",
      message: error.message
    });
  }
});

// GET /api/jobs - Get all job listings
router.get("/", async (req, res) => {
  try {
    // Query jobs ordered by postedDate (newest first)
    const jobsQuery = query(
      collection(db, "jobs"),
      orderBy("postedDate", "desc")
    );

    const querySnapshot = await getDocs(jobsQuery);
    const jobs = [];

    querySnapshot.forEach((doc) => {
      const data = doc.data();
      jobs.push({
        id: doc.id,
        companyName: data.companyName,
        role: data.role,
        aboutJob: data.aboutJob,
        companyOverview: data.companyOverview,
        jobDescription: data.jobDescription,
        preferredQualifications: data.preferredQualifications || "",
        minimumQualifications: data.minimumQualifications,
        company: data.company || data.companyName,
        location: data.location || "Not specified",
        type: data.type || "Full-time",
        postedBy: data.postedBy || "Anonymous",
        postedByEmail: data.postedByEmail || "",
        postedDate: data.postedDate?.toDate?.()?.toISOString() || data.postedDate || new Date().toISOString()
      });
    });

    res.status(200).json({
      success: true,
      count: jobs.length,
      jobs
    });
  } catch (error) {
    console.error("Error fetching jobs:", error);
    res.status(500).json({
      error: "Failed to fetch job listings",
      message: error.message
    });
  }
});

// GET /api/jobs/:id - Get a specific job by ID
router.get("/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const jobDoc = await getDoc(doc(db, "jobs", id));
    
    if (!jobDoc.exists()) {
      return res.status(404).json({
        error: "Job not found"
      });
    }

    const data = jobDoc.data();
    res.status(200).json({
      success: true,
      job: {
        id: jobDoc.id,
        ...data,
        postedDate: data.postedDate?.toDate?.()?.toISOString() || data.postedDate || new Date().toISOString()
      }
    });
  } catch (error) {
    console.error("Error fetching job:", error);
    res.status(500).json({
      error: "Failed to fetch job",
      message: error.message
    });
  }
});

export default router;
