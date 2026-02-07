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

### Authentication
- `POST /api/auth/register` - Register a new user
- `POST /api/auth/login` - Login user
- `GET /api/auth/verify` - Verify user by email (query param: `?email=user@example.com`)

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

## API Usage Examples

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
- Add email verification for new registrations
- Implement password reset functionality

## Project Structure

```
verified-resumes-BE/
├── config/
│   └── firebase.js      # Firebase configuration with Firestore
├── routes/
│   ├── index.js         # Main API routes
│   ├── jobs.js          # Job posting endpoints
│   └── auth.js          # Authentication endpoints
├── server.js            # Express server
├── .env                 # Environment variables
└── package.json
```
