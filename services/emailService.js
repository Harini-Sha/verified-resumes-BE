import nodemailer from "nodemailer";
import { Resend } from "resend";
import dotenv from "dotenv";

dotenv.config();

// Initialize Resend if API key is provided
const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;

// Create reusable transporter object using SMTP transport
const createTransporter = () => {
  // For Gmail, you can use OAuth2 or App Password
  // For other providers, adjust settings accordingly
  return nodemailer.createTransport({
    service: process.env.EMAIL_SERVICE || "gmail", // 'gmail', 'outlook', 'yahoo', etc.
    auth: {
      user: process.env.EMAIL_USER, // Your email
      pass: process.env.EMAIL_PASSWORD, // Your email password or app password
    },
  });
};

/**
 * Generate a random 6-digit verification code
 * @returns {string} 6-digit code
 */
export function generateVerificationCode() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

/**
 * Send verification code email
 * @param {string} to - Recipient email address
 * @param {string} code - Verification code
 * @param {string} type - 'registration' or 'login'
 * @returns {Promise<Object>} Email send result
 */
export async function sendVerificationEmail(to, code, type = "registration") {
  try {
    // Option 1: Use Resend (recommended - simpler, no App Password needed)
    if (resend && process.env.RESEND_API_KEY) {
      return await sendEmailWithResend(to, code, type);
    }

    // Option 2: Use Nodemailer (Gmail/SMTP - requires App Password)
    if (!process.env.EMAIL_USER || !process.env.EMAIL_PASSWORD) {
      const errorMsg = "Email configuration is missing. Please set either:\n" +
        "Option 1 (Recommended): RESEND_API_KEY in .env (get free API key from https://resend.com/api-keys)\n" +
        "Option 2: EMAIL_USER and EMAIL_PASSWORD in .env (requires Gmail App Password)";
      console.error("❌ EMAIL ERROR:", errorMsg);
      throw new Error(errorMsg);
    }

    console.log(`📧 Attempting to send email via SMTP to: ${to}`);
    console.log(`   From: ${process.env.EMAIL_USER}`);
    console.log(`   Service: ${process.env.EMAIL_SERVICE || 'gmail'}`);

    const transporter = createTransporter();
    
    // Verify connection before sending
    try {
      await transporter.verify();
      console.log("✅ Email server connection verified");
    } catch (verifyError) {
      console.error("❌ Email server verification failed:", verifyError.message);
      
      // Provide helpful error messages for common Gmail errors
      let errorMessage = `Email server connection failed: ${verifyError.message}`;
      
      if (verifyError.message.includes("Invalid login") || verifyError.message.includes("535")) {
        errorMessage = `Gmail authentication failed. Please check:\n` +
          `1. EMAIL_USER in .env is correct: ${process.env.EMAIL_USER}\n` +
          `2. EMAIL_PASSWORD is an App Password (not your regular password)\n` +
          `3. 2-Step Verification is enabled on your Google account\n` +
          `4. App Password was generated correctly (16 characters, no spaces)\n` +
          `Get App Password: https://myaccount.google.com/apppasswords\n\n` +
          `OR use Resend instead (easier): Set RESEND_API_KEY in .env (get free key from https://resend.com/api-keys)`;
      } else if (verifyError.message.includes("EAUTH")) {
        errorMessage = `Email authentication failed. For Gmail:\n` +
          `- Use an App Password, not your regular password\n` +
          `- Enable 2-Step Verification first\n` +
          `- Remove spaces from the App Password\n\n` +
          `OR use Resend instead (easier): Set RESEND_API_KEY in .env`;
      }
      
      throw new Error(errorMessage);
    }

    const subject = type === "registration" 
      ? "Verify Your Email - Verified Resumes" 
      : "Your Login Verification Code - Verified Resumes";

    const htmlContent = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>Email Verification</title>
        </head>
        <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
          <div style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
            <h1 style="color: white; margin: 0;">Verified Resumes</h1>
          </div>
          
          <div style="background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px;">
            <h2 style="color: #333; margin-top: 0;">
              ${type === "registration" ? "Welcome! Verify Your Email" : "Login Verification Code"}
            </h2>
            
            <p style="font-size: 16px;">
              ${type === "registration" 
                ? "Thank you for registering with Verified Resumes! Please use the verification code below to complete your registration:" 
                : "You requested a login verification code. Use the code below to complete your login:"}
            </p>
            
            <div style="background: white; border: 2px dashed #667eea; border-radius: 8px; padding: 20px; margin: 30px 0; text-align: center;">
              <div style="font-size: 32px; font-weight: bold; color: #667eea; letter-spacing: 5px; font-family: 'Courier New', monospace;">
                ${code}
              </div>
            </div>
            
            <p style="font-size: 14px; color: #666;">
              This code will expire in <strong>10 minutes</strong>. 
              ${type === "registration" 
                ? "If you didn't create an account, please ignore this email." 
                : "If you didn't request this code, please ignore this email."}
            </p>
            
            <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #ddd; font-size: 12px; color: #999; text-align: center;">
              <p>This is an automated email. Please do not reply.</p>
              <p>&copy; ${new Date().getFullYear()} Verified Resumes. All rights reserved.</p>
            </div>
          </div>
        </body>
      </html>
    `;

    const textContent = `
Verified Resumes

${type === "registration" ? "Welcome! Verify Your Email" : "Login Verification Code"}

${type === "registration" 
  ? "Thank you for registering with Verified Resumes! Please use the verification code below to complete your registration:" 
  : "You requested a login verification code. Use the code below to complete your login:"}

Verification Code: ${code}

This code will expire in 10 minutes.
${type === "registration" 
  ? "If you didn't create an account, please ignore this email." 
  : "If you didn't request this code, please ignore this email."}

---
This is an automated email. Please do not reply.
© ${new Date().getFullYear()} Verified Resumes. All rights reserved.
    `;

    const mailOptions = {
      from: `"verifiedResumes" <${process.env.EMAIL_USER}>`,
      to: to,
      subject: subject,
      text: textContent,
      html: htmlContent,
    };

    const info = await transporter.sendMail(mailOptions);
    
    console.log("✅ Verification email sent successfully!");
    console.log("   Message ID:", info.messageId);
    console.log("   To:", to);
    console.log("   Subject:", subject);
    
    return {
      success: true,
      messageId: info.messageId,
      message: "Verification email sent successfully"
    };
  } catch (error) {
    console.error("❌ Error sending verification email:");
    console.error("   Error:", error.message);
    console.error("   Code:", error.code);
    console.error("   Response:", error.response);
    
    // Provide helpful error messages
    let errorMessage = `Failed to send verification email: ${error.message}`;
    
    if (error.code === 'EAUTH') {
      errorMessage = "Email authentication failed. Please check your EMAIL_USER and EMAIL_PASSWORD in .env file. For Gmail, use an App Password, not your regular password.";
    } else if (error.code === 'ECONNECTION') {
      errorMessage = "Could not connect to email server. Please check your internet connection and EMAIL_SERVICE setting.";
    } else if (error.responseCode === 535) {
      errorMessage = "Authentication failed. For Gmail, make sure you're using an App Password (not your regular password) and that 2-Step Verification is enabled.";
    }
    
    throw new Error(errorMessage);
  }
}

/**
 * Send email using Resend API (simpler alternative to Gmail)
 * @param {string} to - Recipient email address
 * @param {string} code - Verification code
 * @param {string} type - 'registration' or 'login'
 * @returns {Promise<Object>} Email send result
 */
async function sendEmailWithResend(to, code, type = "registration") {
  try {
    const subject = type === "registration" 
      ? "Verify Your Email - Verified Resumes" 
      : "Your Login Verification Code - Verified Resumes";

    const fromEmail = process.env.RESEND_FROM_EMAIL || "onboarding@resend.dev";
    
    console.log(`📧 Sending email via Resend to: ${to}`);
    console.log(`   From: ${fromEmail}`);

    const htmlContent = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>Email Verification</title>
        </head>
        <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
          <div style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
            <h1 style="color: white; margin: 0;">Verified Resumes</h1>
          </div>
          
          <div style="background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px;">
            <h2 style="color: #333; margin-top: 0;">
              ${type === "registration" ? "Welcome! Verify Your Email" : "Login Verification Code"}
            </h2>
            
            <p style="font-size: 16px;">
              ${type === "registration" 
                ? "Thank you for registering with Verified Resumes! Please use the verification code below to complete your registration:" 
                : "You requested a login verification code. Use the code below to complete your login:"}
            </p>
            
            <div style="background: white; border: 2px dashed #667eea; border-radius: 8px; padding: 20px; margin: 30px 0; text-align: center;">
              <div style="font-size: 32px; font-weight: bold; color: #667eea; letter-spacing: 5px; font-family: 'Courier New', monospace;">
                ${code}
              </div>
            </div>
            
            <p style="font-size: 14px; color: #666;">
              This code will expire in <strong>10 minutes</strong>. 
              ${type === "registration" 
                ? "If you didn't create an account, please ignore this email." 
                : "If you didn't request this code, please ignore this email."}
            </p>
            
            <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #ddd; font-size: 12px; color: #999; text-align: center;">
              <p>This is an automated email. Please do not reply.</p>
              <p>&copy; ${new Date().getFullYear()} Verified Resumes. All rights reserved.</p>
            </div>
          </div>
        </body>
      </html>
    `;

    const textContent = `
Verified Resumes

${type === "registration" ? "Welcome! Verify Your Email" : "Login Verification Code"}

${type === "registration" 
  ? "Thank you for registering with Verified Resumes! Please use the verification code below to complete your registration:" 
  : "You requested a login verification code. Use the code below to complete your login:"}

Verification Code: ${code}

This code will expire in 10 minutes.
${type === "registration" 
  ? "If you didn't create an account, please ignore this email." 
  : "If you didn't request this code, please ignore this email."}

---
This is an automated email. Please do not reply.
© ${new Date().getFullYear()} Verified Resumes. All rights reserved.
    `;

    const { data, error } = await resend.emails.send({
      from: fromEmail,
      to: to,
      subject: subject,
      html: htmlContent,
      text: textContent,
    });

    if (error) {
      throw new Error(`Resend API error: ${error.message}`);
    }

    console.log("✅ Verification email sent successfully via Resend!");
    console.log("   Message ID:", data?.id);
    console.log("   To:", to);
    
    return {
      success: true,
      messageId: data?.id,
      message: "Verification email sent successfully"
    };
  } catch (error) {
    console.error("❌ Error sending email via Resend:", error);
    throw new Error(`Failed to send verification email via Resend: ${error.message}`);
  }
}

/**
 * Send application verification email
 * @param {string} to - Recipient email address
 * @param {Object} applicationInfo - Application details
 * @returns {Promise<Object>} Email send result
 */
export async function sendApplicationVerificationEmail(to, applicationInfo) {
  try {
    // Use Resend if available, otherwise use SMTP
    if (resend && process.env.RESEND_API_KEY) {
      return await sendApplicationEmailWithResend(to, applicationInfo);
    }

    if (!process.env.EMAIL_USER || !process.env.EMAIL_PASSWORD) {
      throw new Error("Email configuration is missing. Please set RESEND_API_KEY or EMAIL_USER/EMAIL_PASSWORD in .env");
    }

    const transporter = createTransporter();

    const {
      applicantName,
      jobTitle,
      companyName,
      verifiedBy,
      verifiedAt
    } = applicationInfo;

    const subject = `Application Verified - ${jobTitle} at ${companyName}`;

    const htmlContent = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>Application Verified</title>
        </head>
        <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
          <div style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
            <h1 style="color: white; margin: 0;">Verified Resumes</h1>
          </div>
          
          <div style="background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px;">
            <h2 style="color: #333; margin-top: 0;">Application Verified ✅</h2>
            
            <p style="font-size: 16px;">
              Great news! Your application has been verified by ${companyName}.
            </p>
            
            <div style="background: white; border-left: 4px solid #667eea; padding: 20px; margin: 30px 0;">
              <p style="margin: 5px 0;"><strong>Applicant:</strong> ${applicantName}</p>
              <p style="margin: 5px 0;"><strong>Position:</strong> ${jobTitle}</p>
              <p style="margin: 5px 0;"><strong>Company:</strong> ${companyName}</p>
              <p style="margin: 5px 0;"><strong>Verified by:</strong> ${verifiedBy}</p>
              <p style="margin: 5px 0;"><strong>Verified at:</strong> ${verifiedAt || new Date().toLocaleString()}</p>
            </div>
            
            <p style="font-size: 14px; color: #666;">
              Your application is now under review. You will be contacted if you are selected for the next steps.
            </p>
            
            <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #ddd; font-size: 12px; color: #999; text-align: center;">
              <p>This is an automated email. Please do not reply.</p>
              <p>&copy; ${new Date().getFullYear()} Verified Resumes. All rights reserved.</p>
            </div>
          </div>
        </body>
      </html>
    `;

    const textContent = `
Verified Resumes - Application Verified

Great news! Your application has been verified by ${companyName}.

Application Details:
- Applicant: ${applicantName}
- Position: ${jobTitle}
- Company: ${companyName}
- Verified by: ${verifiedBy}
- Verified at: ${verifiedAt || new Date().toLocaleString()}

Your application is now under review. You will be contacted if you are selected for the next steps.

---
This is an automated email. Please do not reply.
© ${new Date().getFullYear()} Verified Resumes. All rights reserved.
    `;

    const mailOptions = {
      from: `"verifiedResumes" <${process.env.EMAIL_USER}>`,
      to: to,
      subject: subject,
      text: textContent,
      html: htmlContent,
    };

    const info = await transporter.sendMail(mailOptions);
    
    console.log("Application verification email sent successfully:", info.messageId);
    
    return {
      success: true,
      messageId: info.messageId,
      message: "Application verification email sent successfully"
    };
  } catch (error) {
    console.error("Error sending application verification email:", error);
    throw new Error(`Failed to send application verification email: ${error.message}`);
  }
}

/**
 * Send application verification email using Resend
 */
async function sendApplicationEmailWithResend(to, applicationInfo) {
  try {
    const {
      applicantName,
      jobTitle,
      companyName,
      verifiedBy,
      verifiedAt
    } = applicationInfo;

    const subject = `Application Verified - ${jobTitle} at ${companyName}`;
    const fromEmail = process.env.RESEND_FROM_EMAIL || "onboarding@resend.dev";

    const htmlContent = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>Application Verified</title>
        </head>
        <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
          <div style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
            <h1 style="color: white; margin: 0;">Verified Resumes</h1>
          </div>
          
          <div style="background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px;">
            <h2 style="color: #333; margin-top: 0;">Application Verified ✅</h2>
            
            <p style="font-size: 16px;">
              Great news! Your application has been verified by ${companyName}.
            </p>
            
            <div style="background: white; border-left: 4px solid #667eea; padding: 20px; margin: 30px 0;">
              <p style="margin: 5px 0;"><strong>Applicant:</strong> ${applicantName}</p>
              <p style="margin: 5px 0;"><strong>Position:</strong> ${jobTitle}</p>
              <p style="margin: 5px 0;"><strong>Company:</strong> ${companyName}</p>
              <p style="margin: 5px 0;"><strong>Verified by:</strong> ${verifiedBy}</p>
              <p style="margin: 5px 0;"><strong>Verified at:</strong> ${verifiedAt || new Date().toLocaleString()}</p>
            </div>
            
            <p style="font-size: 14px; color: #666;">
              Your application is now under review. You will be contacted if you are selected for the next steps.
            </p>
            
            <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #ddd; font-size: 12px; color: #999; text-align: center;">
              <p>This is an automated email. Please do not reply.</p>
              <p>&copy; ${new Date().getFullYear()} Verified Resumes. All rights reserved.</p>
            </div>
          </div>
        </body>
      </html>
    `;

    const { data, error } = await resend.emails.send({
      from: fromEmail,
      to: to,
      subject: subject,
      html: htmlContent,
    });

    if (error) {
      throw new Error(`Resend API error: ${error.message}`);
    }

    console.log("✅ Application verification email sent via Resend!");
    return {
      success: true,
      messageId: data?.id,
      message: "Application verification email sent successfully"
    };
  } catch (error) {
    console.error("❌ Error sending application email via Resend:", error);
    throw new Error(`Failed to send application verification email: ${error.message}`);
  }
}

/**
 * Verify email transporter configuration
 * @returns {Promise<boolean>} True if configuration is valid
 */
export async function verifyEmailConfig() {
  try {
    // Check Resend first (easier)
    if (resend && process.env.RESEND_API_KEY) {
      // Resend doesn't need verification, just check if API key exists
      return true;
    }
    
    // Check SMTP configuration
    if (!process.env.EMAIL_USER || !process.env.EMAIL_PASSWORD) {
      return false;
    }
    
    const transporter = createTransporter();
    await transporter.verify();
    return true;
  } catch (error) {
    console.error("Email configuration error:", error);
    return false;
  }
}
