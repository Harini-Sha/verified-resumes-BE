# Verified Resumes Backend

Express.js backend server with Firebase integration, ready to connect with your frontend.

## Setup

1. Install dependencies:
```bash
npm install
```

2. Configure your `.env` file:
   - Update `FRONTEND_URL` with your frontend application URL
   - Firebase configuration is already set up
   - **Add your Gemini API Key**: Get it from [Google AI Studio](https://makersuite.google.com/app/apikey) and add it to `.env` as `GEMINI_API_KEY=your-api-key-here`
   - **Set Admin Setup Key**: Add `INIT_ADMIN_SECRET=your-super-secret-setup-key` (use a strong, randomly generated string - see Admin Setup section)

3. Start the server:
```bash
# Development mode (with auto-reload)
npm run dev

# Production mode
npm start
```

## API Endpoints

### Health & Test
- `GET /` - Health check
- `GET /api/health` - API health status
- `GET /api/test` - Test endpoint

### Jobs
- `POST /api/jobs` - Create a new job posting
- `GET /api/jobs` - Get all job listings (ordered by newest first)
- `GET /api/jobs/:id` - Get a specific job by ID

### Setup
- `POST /api/setup/admin` - Create the first admin user for a company (one admin per company, requires `setupKey` and `companyName`)

### Authentication
- `POST /api/auth/register` - Register a new user (requires `companyName` field)
- `POST /api/auth/login` - Login user
- `GET /api/auth/verify` - Check user by email (query param: `?email=user@example.com`)

### Users
- `GET /api/users/me/role` - Get current user's role (query param: `?email=user@example.com`)
- `GET /api/users/me` - Get current user's full profile (query param: `?email=user@example.com`)

### Applications
- `POST /api/applications` - Submit a job application (automatically parses resume with Gemini AI)
- `GET /api/applications/job/:jobId` - Get all applications for a specific job (requires `?companyEmail=...` or `?userEmail=...` for authorization)
- `GET /api/applications/my-company` - Get all applications for the logged-in user's company (requires `?userEmail=...` - uses company name from registration)
- `GET /api/applications/company/:companyName` - Get all applications for a company (requires `?companyEmail=...` or `?userEmail=...` for authorization)
- `GET /api/applications/my-applications` - Get all applications submitted by a user (requires `?applicantEmail=...`)
- `POST /api/applications/:applicationId/verify` - Mark application as verified (requires `companyEmail` or `userEmail` in body for authorization)
- `POST /api/applications/:applicationId/comments` - Add comment to application (requires `companyEmail` or `userEmail` in body for authorization)
- `PATCH /api/applications/:applicationId/status` - Update application status (requires `companyEmail` or `userEmail` in body for authorization)

### Previous Company Verifications
- `POST /api/previous-company-verifications` - Create a verification request for applicant's previous work experience
- `GET /api/previous-company-verifications/application/:applicationId` - Get all verifications for an application (current company view)
- `GET /api/previous-company-verifications/previous-company/:companyEmail` - Get all verification requests for a previous company (separate UI endpoint)
  - Query params: `?status=pending|verified|all` (optional filter)
  - Query params: `?companyName=CompanyName` (optional - filter by company name instead of email)
- `GET /api/previous-company-verifications/by-company-name/:companyName` - Get all verification requests by company name (alternative endpoint)
  - Query params: `?status=pending|verified|all` (optional filter)
- `GET /api/previous-company-verifications/:verificationId` - Get a specific verification
- `POST /api/previous-company-verifications/:verificationId/verify` - Verify applicant's previous work experience (previous company action)
- `POST /api/previous-company-verifications/:verificationId/comments` - Add comment to verification (previous company action)
- `POST /api/previous-company-verifications/:verificationId/send-email` - Send verification email to previous company

### Current Company Verifications
- `GET /api/current-company-verifications/company/:companyEmail` - Get all verification requests for current company (main endpoint)
  - Query params: `?status=pending|verified|all` (optional filter)
  - Query params: `?companyName=CompanyName` (optional - filter by company name instead of email)
- `GET /api/current-company-verifications/by-company-name/:companyName` - Get verifications by company name
  - Query params: `?status=pending|verified|all` (optional filter)
- `GET /api/current-company-verifications/:verificationId` - Get a specific verification
- `POST /api/current-company-verifications/:verificationId/verify` - Verify/approve applicant
- `POST /api/current-company-verifications/:verificationId/comments` - Add a comment
- `GET /api/current-company-verifications/:verificationId/resume` - View/download resume
  - Query params: `?download=true` to download file, otherwise returns JSON

## Frontend Integration

### CORS Configuration
The backend is configured to accept requests from the URL specified in `FRONTEND_URL` environment variable (default: `http://localhost:3000`).

### Making Requests from Frontend

```javascript
// Example: Fetch from your frontend
const response = await fetch('http://localhost:5000/api/test');
const data = await response.json();
console.log(data); // { message: "Backend is connected!" }
```

### Update CORS Origin
If your frontend runs on a different port or URL, update the `FRONTEND_URL` in `.env`:

```env
FRONTEND_URL=http://localhost:5173  # or your frontend URL
```

## Firebase

Firebase and Firestore are initialized and ready to use. Import them in your routes:

```javascript
import { app, db } from '../config/firebase.js';
```

### Firestore Collections

- `jobs` - Stores job postings
- `users` - Stores user accounts and login information
  - Includes `role` field: `"ADMIN"` or `"USER"` (default: `"USER"`)
  - Includes `companyName` field for filtering applicants
- `applications` - Stores job applications (links applicants to jobs and companies)
  - Includes `parsedResume` field with AI-extracted company experiences, skills, and education
- `previousCompanyVerifications` - Stores verification requests for applicant's previous work experience
  - Maps applicant → previous company → current company (applying to)
  - Includes verification status, comments, resume data
  - Links to `applicationId` to connect with current job application
- `currentCompanyVerifications` - Stores verification requests for applicant's current employment
  - Created automatically when application is submitted with `isCurrentlyWorking: true`
  - Maps applicant → current company → applying company
  - Includes verification status, comments, resume data, current designation, years of experience
  - Links to `applicationId` to connect with job application
- `currentCompanyMappings` - Mapping collection for easier querying of current company verifications
- `applicantCompanyMappings` - Mapping collection for easier querying of previous company verifications

## API Usage Examples

### Admin Setup (One Admin Per Company)

```javascript
// Create the first admin user for a company (one admin per company)
const response = await fetch('http://localhost:5000/api/setup/admin', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    email: 'admin@company.com',
    password: 'SecurePassword123',
    setupKey: 'your-super-secret-setup-key', // Must match INIT_ADMIN_SECRET in .env
    companyName: 'Tech Corp' // Required: Company name for this admin
  })
});

const data = await response.json();
// Success: { success: true, message: "Admin account created successfully for Tech Corp", companyName: "Tech Corp", adminEmail: "admin@company.com" }
// Error: { success: false, error: "..." }
```

**Important Notes:**
- This endpoint allows **one admin per company**. Each company can create their first admin.
- If an admin already exists for a company, it returns 403 Forbidden for that company.
- Different companies can each have their own admin.
- The `setupKey` must match the `INIT_ADMIN_SECRET` value in your `.env` file.
- Use a strong, randomly generated string for `INIT_ADMIN_SECRET` in production.
- Never commit `INIT_ADMIN_SECRET` to version control.
- The `companyName` must match the company name used in job postings and user registrations.

### Post a Job

```javascript
const response = await fetch('http://localhost:5000/api/jobs', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    companyName: 'Tech Corp',
    role: 'Software Engineer',
    aboutJob: 'We are looking for...',
    companyOverview: 'Our company...',
    jobDescription: 'The ideal candidate...',
    preferredQualifications: 'Nice to have...',
    minimumQualifications: 'Must have...',
    postedBy: 'John Doe',
    postedByEmail: 'john@example.com',
    location: 'San Francisco, CA',
    type: 'Full-time'
  })
});
const data = await response.json();
```

### Get All Jobs

```javascript
const response = await fetch('http://localhost:5000/api/jobs');
const data = await response.json();
console.log(data.jobs); // Array of job listings
```

### Register User

```javascript
const response = await fetch('http://localhost:5000/api/auth/register', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    name: 'John Doe',
    email: 'john@example.com',
    password: 'securepassword123'
  })
});
```

### Login User

```javascript
const response = await fetch('http://localhost:5000/api/auth/login', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    email: 'john@example.com',
    password: 'securepassword123'
  })
});

const data = await response.json();
// Response: { success: true, message: "Login successful", user: {...} }
```

### Get User Role

```javascript
// Get current user's role
const response = await fetch('http://localhost:5000/api/users/me/role?email=john@example.com');
const data = await response.json();
// Response: 
// {
//   "success": true,
//   "email": "john@example.com",
//   "role": "USER", // or "ADMIN"
//   "companyName": "Tech Corp",
//   "name": "John Doe",
//   "emailVerified": true
// }
```

### Get User Profile

```javascript
// Get current user's full profile (without password)
const response = await fetch('http://localhost:5000/api/users/me?email=john@example.com');
const data = await response.json();
// Response: 
// {
//   "success": true,
//   "user": {
//     "id": "user-id",
//     "email": "john@example.com",
//     "role": "USER",
//     "companyName": "Tech Corp",
//     "name": "John Doe",
//     "emailVerified": true,
//     "createdAt": "2024-01-15T10:30:00.000Z"
//   }
// }
```

### Submit Job Application (with Resume Parsing)

```javascript
// Option 1: Submit with resume text (will be parsed automatically)
// Include current company info if applicant is currently working
const response = await fetch('http://localhost:5000/api/applications', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    jobId: 'job-id-here',
    applicantName: 'Jane Doe',
    applicantEmail: 'jane@example.com',
    companyName: 'Tech Corp',
    companyEmail: 'hr@techcorp.com', // Email of company who posted the job
    resumeText: 'Jane Doe\nSoftware Engineer\n\nExperience:\nTech Company A (2020-2022)\n- Developed web applications...\n\nTech Company B (2022-2024)\n- Led team of 5 developers...', // Resume text content
    resumeFileName: 'resume.pdf', // Optional: Resume file name
    currentCompany: 'Techbuilds', // Optional: Current company name (if currently working)
    currentDesignation: 'Software Developer', // Optional: Current job title
    isCurrentlyWorking: true, // Optional: Set to true if currently employed
    yearsOfExperience: '3', // Optional: Years of experience
    coverLetter: 'I am interested in...', // Optional
    additionalInfo: 'Additional information...' // Optional
  })
});

// Note: If isCurrentlyWorking is true and currentCompany is provided,
// a verification request will be automatically created for the current company

// Option 2: Submit with resume URL (will be fetched and parsed)
const response2 = await fetch('http://localhost:5000/api/applications', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    jobId: 'job-id-here',
    applicantName: 'Jane Doe',
    applicantEmail: 'jane@example.com',
    companyName: 'Tech Corp',
    companyEmail: 'hr@techcorp.com',
    resumeUrl: 'https://example.com/resume.pdf', // Will be fetched and parsed
    coverLetter: 'I am interested in...'
  })
});

// Response includes parsed resume data:
// {
//   "success": true,
//   "application": {
//     "parsedResume": {
//       "companies": [
//         {
//           "company": "Tech Company A",
//           "position": "Software Engineer",
//           "details": ["Developed web applications", "..."],
//           "duration": "2020-2022"
//         }
//       ],
//       "skills": ["JavaScript", "React", "Node.js"],
//       "education": "Bachelor's in Computer Science"
//     }
//   }
// }
```

### Get Applications for a Job (Company View)

```javascript
// Only the company who posted the job can view applications
const response = await fetch('http://localhost:5000/api/applications/job/job-id-here?companyEmail=hr@techcorp.com');
const data = await response.json();
console.log(data.applications); // Array of applications
```

### Get All Applications for a Company

```javascript
// Get all applications across all jobs for a company
const response = await fetch('http://localhost:5000/api/applications/company/Tech%20Corp?companyEmail=hr@techcorp.com');
const data = await response.json();
console.log(data.applications); // Array of all applications
```

### Get My Applications (Applicant View)

```javascript
// Get all applications submitted by a user
const response = await fetch('http://localhost:5000/api/applications/my-applications?applicantEmail=jane@example.com');
const data = await response.json();
console.log(data.applications); // Array of user's applications
```

### Update Application Status

```javascript
// Company can update application status (pending, reviewed, accepted, rejected)
const response = await fetch('http://localhost:5000/api/applications/application-id-here/status', {
  method: 'PATCH',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    status: 'reviewed', // or 'accepted', 'rejected'
    companyEmail: 'hr@techcorp.com' // For authorization
  })
});
```

### Verify Application

```javascript
// Option 1: Using company email (legacy)
const response = await fetch('http://localhost:5000/api/applications/application-id-here/verify', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    companyEmail: 'hr@techcorp.com' // For authorization
  })
});

// Option 2: Using user email (uses company name from registration)
const response2 = await fetch('http://localhost:5000/api/applications/application-id-here/verify', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    userEmail: 'hr@techcorp.com' // Uses companyName from registration
  })
});

// Response:
// {
//   "success": true,
//   "message": "Application verified successfully",
//   "applicationId": "...",
//   "applicantEmail": "applicant@example.com",
//   "applicantName": "Jane Doe",
//   "verified": true,
//   "verifiedBy": "hr@techcorp.com",
//   "verifiedAt": "2024-01-15T10:30:00.000Z"
// }
```

### Previous Company Verifications

#### Create Verification Request

```javascript
// Create a verification request for applicant's previous work experience
const response = await fetch('http://localhost:5000/api/previous-company-verifications', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    applicantEmail: 'applicant@example.com',
    applicantName: 'Jane Doe',
    previousCompanyName: 'Previous Company Inc',
    previousCompanyEmail: 'hr@previouscompany.com',
    position: 'Software Engineer',
    duration: '2020-2022',
    applicationId: 'application-id-here',
    currentCompanyName: 'Tech Corp',
    resumeUrl: 'https://example.com/resume.pdf',
    resumeText: 'Resume text content...'
  })
});
```

#### Get Verifications for Application

```javascript
// Get all previous company verifications for an application
const response = await fetch('http://localhost:5000/api/previous-company-verifications/application/application-id-here');
const data = await response.json();
// Response includes all verifications with status, comments, resume data
```

#### Get Verifications for Previous Company

```javascript
// Option 1: Get by email
const response = await fetch('http://localhost:5000/api/previous-company-verifications/previous-company/hr@previouscompany.com');
const data = await response.json();

// Option 2: Get by company name (using query param)
const response2 = await fetch('http://localhost:5000/api/previous-company-verifications/previous-company/hr@previouscompany.com?companyName=Previous Company Inc');
const data2 = await response2.json();

// Option 3: Get by company name (dedicated endpoint)
const response3 = await fetch('http://localhost:5000/api/previous-company-verifications/by-company-name/Previous Company Inc');
const data3 = await response3.json();

// Response includes all pending/completed verifications for that company with resume data:
// {
//   "success": true,
//   "companyName": "Previous Company Inc",
//   "count": 5,
//   "pendingCount": 3,
//   "verifiedCount": 2,
//   "verifications": [
//     {
//       "id": "...",
//       "applicantName": "Jane Doe",
//       "applicantEmail": "jane@example.com",
//       "resumeUrl": "https://...",
//       "resumeText": "Resume content...",
//       "verified": false,
//       ...
//     }
//   ],
//   "pending": [...],
//   "verified": [...]
// }
```

#### Verify Applicant's Previous Work

```javascript
// Previous company verifies the applicant worked there
const response = await fetch('http://localhost:5000/api/previous-company-verifications/verification-id-here/verify', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    verifiedBy: 'John Manager',
    verifiedByEmail: 'hr@previouscompany.com',
    comment: 'Jane worked here from 2020-2022 as Software Engineer. Excellent performance.'
  })
});
```

#### Add Comment to Verification

```javascript
// Add comment to a verification
const response = await fetch('http://localhost:5000/api/previous-company-verifications/verification-id-here/comments', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    comment: 'Additional details about the applicant',
    commenterName: 'John Manager',
    commenterEmail: 'hr@previouscompany.com'
  })
});
```

#### Send Verification Email

```javascript
// Send verification email to previous company
const response = await fetch('http://localhost:5000/api/previous-company-verifications/verification-id-here/send-email', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    senderEmail: 'hr@techcorp.com',
    senderName: 'Tech Corp HR'
  })
});
// Response includes verificationLink for the previous company to use
```

### Current Company Verifications

#### Get Verifications for Current Company

```javascript
// Get all verification requests for current company
// Automatically fetches company name from user registration
const response = await fetch('http://localhost:5000/api/current-company-verifications/company/hr@currentcompany.com?status=pending');
const data = await response.json();

// Response includes all verifications with resume data:
// {
//   "success": true,
//   "companyName": "Techbuilds",
//   "count": 5,
//   "pendingCount": 3,
//   "verifiedCount": 2,
//   "verifications": [
//     {
//       "id": "...",
//       "applicantName": "Jane Doe",
//       "applicantEmail": "jane@example.com",
//       "currentDesignation": "Software Developer",
//       "yearsOfExperience": "3",
//       "applyingToCompanyName": "Tech Corp",
//       "resumeUrl": "https://...",
//       "resumeText": "Resume content...",
//       "resumeFileName": "resume.pdf",
//       "verified": false,
//       "comments": [],
//       ...
//     }
//   ],
//   "pending": [...],
//   "verified": [...]
// }
```

#### Verify/Approve Applicant

```javascript
// Current company verifies the applicant
const response = await fetch('http://localhost:5000/api/current-company-verifications/verification-id-here/verify', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    verifiedByEmail: 'hr@currentcompany.com',
    verifiedBy: 'John Manager',
    verified: true // Set to false to unverify
  })
});
```

#### Add Comment

```javascript
// Add comment to a verification
const response = await fetch('http://localhost:5000/api/current-company-verifications/verification-id-here/comments', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    commenterEmail: 'hr@currentcompany.com',
    commenterName: 'John Manager',
    comment: 'This employee has been with us for 3 years and is excellent.'
  })
});
```

#### Download Resume

```javascript
// Get resume data as JSON
const response = await fetch('http://localhost:5000/api/current-company-verifications/verification-id-here/resume?companyEmail=hr@currentcompany.com');
const data = await response.json();

// Download resume file
window.open('http://localhost:5000/api/current-company-verifications/verification-id-here/resume?download=true&companyEmail=hr@currentcompany.com', '_blank');
```

### Add Comment to Application

```javascript
// Company can add comments to applications
const response = await fetch('http://localhost:5000/api/applications/application-id-here/comments', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    comment: 'Great candidate! Strong background in React.',
    commenterEmail: 'hr@techcorp.com',
    commenterName: 'John HR Manager', // Optional
    companyEmail: 'hr@techcorp.com' // For authorization
  })
});

// Response includes the new comment with formatted dates
// {
//   "success": true,
//   "comment": {
//     "id": "1234567890",
//     "comment": "Great candidate! Strong background in React.",
//     "commenterEmail": "hr@techcorp.com",
//     "commenterName": "John HR Manager",
//     "createdAt": "2024-01-15T10:30:00.000Z"
//   }
// }
```

## AI-Powered Resume Parsing

✅ **Gemini AI Integration**: 
- Automatically parses resumes when applications are submitted
- Extracts structured data: companies, positions, achievements, skills, education
- Returns JSON format for easy analysis and matching
- Supports both resume text and resume URLs
- Parsed data is stored in the `parsedResume` field of each application

### Parsed Resume Format:
```json
{
  "companies": [
    {
      "company": "Company Name",
      "position": "Job Title",
      "details": ["Achievement 1", "Achievement 2"],
      "duration": "2020-2022"
    }
  ],
  "skills": ["Skill1", "Skill2"],
  "education": "Degree Information"
}
```

## Security Features

✅ **Password Security**: 
- Passwords are hashed using **bcryptjs** with 12 salt rounds (industry standard)
- One-way hashing ensures passwords cannot be decrypted
- Password comparison uses secure `bcrypt.compare()` method
- Minimum password length requirement: 8 characters

### Additional Security Recommendations for Production:
- Implement JWT tokens for session management
- Add rate limiting to prevent brute force attacks
- Use HTTPS in production
- Consider using Firebase Admin SDK for enhanced backend security
- Implement password reset functionality

## Project Structure

```
verified-resumes-BE/
├── config/
│   └── firebase.js      # Firebase configuration with Firestore
├── routes/
│   ├── index.js         # Main API routes
│   ├── jobs.js          # Job posting endpoints
│   ├── auth.js          # Authentication endpoints
│   └── applications.js  # Job application endpoints
├── services/
│   └── resumeParser.js  # Gemini AI resume parsing service
├── server.js            # Express server
├── .env                 # Environment variables
└── package.json
```
