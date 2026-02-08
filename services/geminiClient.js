import { GoogleGenAI } from "@google/genai";
import dotenv from "dotenv";

dotenv.config();

// Note: Part is a TypeScript type only, not exported as a runtime value
// In TypeScript, you can import it as: import type { Part } from "@google/genai";
// For JavaScript, we use the Part structure inline: { text?: string, inlineData?: { data: string, mimeType: string } }

/**
 * Supported LLM models
 * @type {string[]}
 */
const SUPPORTED_LLM_MODELS = [
	"gemini-2.0-flash",
	"gemini-2.5-flash",
	"gemini-2.5-pro",
	"gemini-3-flash-preview",
	"gemini-3-pro-preview",
	"gemini-3-pro-image-preview",
];

/**
 * Convert a string value to a valid LLM model name
 * @param {string} value - The model name to validate
 * @param {string} [fallback="gemini-2.0-flash"] - Fallback model if value is invalid
 * @returns {string} Valid LLM model name
 */
export function toLLMModel(value, fallback = "gemini-2.0-flash") {
	if (!value || typeof value !== "string") {
		return fallback;
	}

	const normalizedValue = value.trim().toLowerCase();
	
	// Check if the value matches any supported model (case-insensitive)
	const matchedModel = SUPPORTED_LLM_MODELS.find(
		(model) => model.toLowerCase() === normalizedValue
	);

	if (matchedModel) {
		return matchedModel;
	}

	// If no match found, return fallback
	console.warn(
		`[Gemini] Invalid model name "${value}", falling back to "${fallback}"`
	);
	return fallback;
}

/**
 * Call Gemini model to generate content
 * @param {Object} options - Configuration options
 * @param {string} options.model - The model name (e.g., "gemini-2.0-flash" or "gemini-2.5-pro")
 * @param {string} options.prompt - The prompt to send to Gemini
 * @param {string} [options.systemPrompt] - Optional system instruction
 * @param {Array} [options.parts] - Optional parts array for attachments (Part[] format)
 * @param {Object} [options.responseSchema] - Optional JSON schema for structured output
 * @param {string} [options.apiKey] - Optional API key (defaults to GEMINI_API_KEY env var)
 * @param {number} [options.temperature] - Optional temperature (defaults to 0.7)
 * @param {number} [options.candidateCount] - Optional candidate count (defaults to 1)
 * @returns {Promise<string>} The generated text response
 */
export async function callGeminiModel({
	model = process.env.GEMINI_MODEL || "gemini-2.0-flash",
	prompt,
	systemPrompt = undefined,
	parts = [],
	responseSchema = undefined,
	apiKey,
	temperature = 0.7,
	candidateCount = 1,
}) {
	// Validate and normalize the model name
	const validatedModel = toLLMModel(model, "gemini-2.0-flash");

	console.log("[Gemini] Calling Gemini model");
	console.log(`[Gemini] Model: ${validatedModel}${model !== validatedModel ? ` (requested: ${model})` : ""}`);
	console.log(`[Gemini] Prompt length: ${prompt.length}`);
	console.log(`[Gemini] Parts count: ${parts.length}`);

	const finalApiKey = apiKey || process.env.GEMINI_API_KEY;

	if (!finalApiKey) {
		console.error("[Gemini] GEMINI_API_KEY is not set");
		throw new Error(
			"GEMINI_API_KEY is not set. Please configure your LLM settings.",
		);
	}

	if (!prompt || prompt.trim().length === 0) {
		throw new Error("Prompt is required");
	}

	try {
		const genAI = new GoogleGenAI({ apiKey: finalApiKey });

		// Build user parts: attachments (inlineData) + main prompt text.
		// Parts format: { text?: string, inlineData?: { data: string, mimeType: string } }
		// Convert parts to proper Part format for Gemini API
		const geminiParts = (parts || []).map((part) => {
			if (part.inlineData) {
				return {
					inlineData: {
						data: part.inlineData.data,
						mimeType: part.inlineData.mimeType,
					},
				};
			} else if (part.text) {
				return { text: part.text };
			}
			return {};
		}).filter((p) => {
			// Filter out any malformed part
			return p.text?.toString().trim() || p.inlineData?.data;
		});

		// Build contents - can be string or array of Content objects
		// Content format: { role: "user", parts: Part[] }
		let contents;
		if (geminiParts.length > 0) {
			// If we have attachments, use array format with parts
			const allUserParts = [...geminiParts, { text: prompt }];
			contents = [{ role: "user", parts: allUserParts }];
		} else {
			// Simple string format for text-only prompts
			contents = prompt;
		}

		// Build config object
		const config = {
			temperature,
			candidateCount,
			// Only use JSON response type if a schema is provided
			...(responseSchema
				? {
						responseMimeType: "application/json",
						responseSchema: responseSchema,
					}
				: {}),
			...(systemPrompt && systemPrompt.trim()
				? { systemInstruction: systemPrompt.trim() }
				: {}),
		};

		const request = {
			model: validatedModel,
			contents,
			config,
		};

		console.log("[Gemini] Sending request to Gemini model", {
			hasAttachments: geminiParts.length > 0,
			hasSystemInstruction: Boolean(systemPrompt && systemPrompt.trim()),
		});

		const result = await genAI.models.generateContent(request);
		const text = result.text || "No response";

		console.log("[Gemini] Received response from Gemini model");
		console.log(`[Gemini] Response length: ${text.length}`);

		return text;
	} catch (error) {
		if (error instanceof Error) {
			console.error("[Gemini] Error calling Gemini model", {
				message: error.message,
				stack: error.stack,
			});
		} else {
			console.error("[Gemini] Error calling Gemini model", {
				error: JSON.stringify(error),
			});
		}
		throw error;
	}
}

/**
 * Generate content using Gemini AI (simplified wrapper for backward compatibility)
 * @param {string} prompt - The prompt to send to Gemini
 * @param {Object} [options] - Optional configuration
 * @param {string} [options.model] - Model name (defaults to "gemini-2.0-flash" or GEMINI_MODEL env var)
 * @param {string} [options.systemPrompt] - Optional system instruction
 * @param {number} [options.temperature] - Optional temperature (defaults to 0.7)
 * @returns {Promise<string>} The generated text response
 */
export async function generateWithGemini(prompt, options = {}) {
	const {
		model = process.env.GEMINI_MODEL || "gemini-2.0-flash",
		systemPrompt,
		temperature = 0.7,
	} = options;

	// Validate model name before calling
	const validatedModel = toLLMModel(model, "gemini-2.0-flash");

	return await callGeminiModel({
		model: validatedModel,
		prompt,
		systemPrompt,
		temperature,
	});
}
