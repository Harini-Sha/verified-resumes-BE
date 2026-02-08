import { PDFParse } from "pdf-parse";
import { generateWithGemini } from "./geminiClient.js";

/**
 * Parse resume text using Gemini AI to extract company experiences
 * @param {string} resumeText - The resume text content
 * @returns {Promise<Object>} Parsed resume data with companies and details
 */
export async function parseResume(resumeText) {
  try {
    if (!resumeText || resumeText.trim().length === 0) {
      throw new Error("Resume text is required");
    }

    const prompt = `Analyze the following resume and extract work experience information. 
Return ONLY a valid JSON object in this exact format (no markdown, no code blocks, just pure JSON):

{
  "companies": [
    {
      "company": "Company Name",
      "position": "Job Title/Role",
      "details": [
        "Specific achievement or responsibility 1",
        "Specific achievement or responsibility 2",
        "Specific achievement or responsibility 3"
      ],
      "duration": "Start Date - End Date or Duration"
    }
  ],
  "skills": ["skill1", "skill2", "skill3"],
  "education": "Highest education level or degree"
}

Instructions:
- Extract ALL companies/employers mentioned in the resume
- For each company, list specific details, achievements, responsibilities, or projects
- Include job position/title for each company
- Include duration/date range if available
- Extract key skills mentioned
- Extract education information
- If no work experience is found, return empty companies array: {"companies": [], "skills": [], "education": ""}
- Return ONLY valid JSON, no explanations or additional text

Resume text:
${resumeText}`;

    let text = await generateWithGemini(prompt);

    // Clean up the response - remove markdown code blocks if present
    text = text.trim();
    if (text.startsWith("```json")) {
      text = text.replace(/```json\n?/g, "").replace(/```\n?/g, "");
    } else if (text.startsWith("```")) {
      text = text.replace(/```\n?/g, "").replace(/```\n?/g, "");
    }

    // Parse JSON
    const parsedData = JSON.parse(text);

    // Validate and structure the response
    const structuredData = {
      companies: Array.isArray(parsedData.companies) ? parsedData.companies : [],
      skills: Array.isArray(parsedData.skills) ? parsedData.skills : [],
      education: parsedData.education || "",
      rawResume: resumeText, // Keep original resume text
      parsedAt: new Date().toISOString()
    };

    // Ensure each company has required fields
    structuredData.companies = structuredData.companies.map((company) => ({
      company: company.company || "Unknown Company",
      position: company.position || "Not specified",
      details: Array.isArray(company.details) ? company.details : [],
      duration: company.duration || "Not specified"
    }));

    return structuredData;
  } catch (error) {
    console.error("Error parsing resume with Gemini:", error);
    
    // Return a structured error response
    throw new Error(`Failed to parse resume: ${error.message}`);
  }
}

/**
 * Parse PDF buffer to extract text
 * @param {Buffer} pdfBuffer - PDF file buffer
 * @returns {Promise<string>} Extracted text from PDF
 */
export async function parsePdfBuffer(pdfBuffer) {
  try {
    const parser = new PDFParse({ data: pdfBuffer });
    const result = await parser.getText();
    await parser.destroy(); // Clean up resources
    return result.text;
  } catch (error) {
    console.error("Error parsing PDF buffer:", error);
    throw new Error(`Failed to parse PDF: ${error.message}`);
  }
}

/**
 * Fetch resume content from URL (if resume is hosted online)
 * @param {string} resumeUrl - URL to the resume
 * @returns {Promise<string>} Resume text content
 */
export async function fetchResumeFromUrl(resumeUrl) {
  try {
    const response = await fetch(resumeUrl);
    if (!response.ok) {
      throw new Error(`Failed to fetch resume from URL: ${response.statusText}`);
    }
    
    const contentType = response.headers.get('content-type') || '';
    
    // If it's a PDF, parse it
    if (contentType.includes('application/pdf') || resumeUrl.toLowerCase().endsWith('.pdf')) {
      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      return await parsePdfBuffer(buffer);
    }
    
    // Otherwise, try to get text content
    const text = await response.text();
    return text;
  } catch (error) {
    console.error("Error fetching resume from URL:", error);
    throw new Error(`Failed to fetch resume from URL: ${error.message}`);
  }
}
