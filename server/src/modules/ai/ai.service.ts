import mongoose, { Schema, type Model, type Document, type Query } from 'mongoose';
import { env } from '../../config/env.js';

/**
 * Crop document schema (confirmed — D5, D9A–D9D).
 * Maps to the physical `crops` collection; application model follows
 * D1 (shared with Better Auth users domain via additionalFields) but crops
 * are Admin-owned, not auth-owned.
 */
export interface ICropDocument extends Document {
  name: string;
  category: 'Fruit' | 'Vegetable' | 'Rice & Grain' | 'Fish' | 'Honey & Dairy' | 'Spice';
  image?: string | null;
  season?: string;
  description?: string;
  isActive: boolean;
  createdAt: Date;
}

/** Mongoose schema for crops (Proposed mechanism, confirmed by D1 Option A). */
const cropSchema = new Schema<ICropDocument>(
  {
    name: { type: String, required: true, trim: true, unique: true },
    category: { type: String, required: true },
    image: { type: String, required: false },
    season: { type: String, required: false },
    description: { type: String, required: false },
    isActive: { type: Boolean, required: true, default: true },
  },
  { timestamps: false, strict: true }
);

export const CropModel: Model<ICropDocument> =
  (mongoose.models['Crop'] as Model<ICropDocument> | undefined) ??
  mongoose.model<ICropDocument>('Crop', cropSchema);

/**
 * Batch document schema (confirmed — D7A, D8A, D10).
 * Maps to the physical `batches` collection; verified-operator-owned.
 * Snapshot fields (cropName, category, pricePerKg, deliveryCharge, farmName,
 * operatorName, operatorEmail) are immutable after creation (Proposed, §3.4).
 */
export interface IBatchDocument extends Document {
  cropId: mongoose.Types.ObjectId;
  cropName: string;
  category: string;
  title: string;
  description: string;
  image?: string | null;
  district: string;
  harvestDate: Date;
  totalKg: number;
  availableKg: number;
  pricePerKg: number;
  minOrderKg: number;
  deliveryCharge: number;
  status: 'open' | 'dispatched' | 'delivered' | 'cancelled';
  operatorName: string;
  operatorEmail: string;
  farmName: string;
  createdAt: Date;
}

/** Mongoose schema for batches (Proposed mechanism). */
const batchSchema = new Schema<IBatchDocument>(
  {
    cropId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'Crop' },
    cropName: { type: String, required: true },
    category: { type: String, required: true },
    title: { type: String, required: true },
    description: { type: String, required: true },
    image: { type: String, required: false },
    district: { type: String, required: true },
    harvestDate: { type: Date, required: true },
    totalKg: { type: Number, required: true },
    availableKg: { type: Number, required: true },
    pricePerKg: { type: Number, required: true },
    minOrderKg: { type: Number, required: true },
    deliveryCharge: { type: Number, required: true },
    status: { type: String, required: true, default: 'open' },
    operatorName: { type: String, required: true },
    operatorEmail: { type: String, required: true },
    farmName: { type: String, required: true },
  },
  { timestamps: false, strict: true }
);

export const BatchModel: Model<IBatchDocument> =
  (mongoose.models['Batch'] as Model<IBatchDocument> | undefined) ??
  mongoose.model<IBatchDocument>('Batch', batchSchema);

/**
 * Error categories for AI service failures.
 * Used as a discriminated union to allow the controller to map
 * each category to the appropriate HTTP status code without
 * fragile message-keyword matching.
 */
export type AIErrorCategory = 'rate_limit' | 'unavailable' | 'internal' | 'validation';

/**
 * The result type returned by getAIResponse().
 * On success: success===true, response contains the generated text.
 * On failure: success===false, category identifies the failure type,
 *             message is a user-safe display string (no SDK errors, no keys).
 */
export interface AIServiceResultSuccess {
  success: true;
  response: string;
}

export interface AIServiceResultFailure {
  success: false;
  category: AIErrorCategory;
  message: string;
}

export type AIServiceResult = AIServiceResultSuccess | AIServiceResultFailure;

/**
 * Validates that a buyer message is non-empty and at most 500 characters
 * after trimming. Returns the sanitised message string, or throws.
 *
 * The controller applies the identical rule: it trims once, rejects empty
 * (post-trim) strings, and rejects lengths greater than 500, so the limit
 * and empty/whitespace handling are defined consistently in one place
 * semantically (controller pre-check for early 400s, service check as the
 * authoritative boundary for direct callers).
 */
function validateMessage(message: unknown): string {
  if (typeof message !== 'string') {
    throw new Error('Message must be a string.');
  }
  const trimmed = message.trim();
  if (trimmed.length === 0) {
    throw new Error('Message must be non-empty.');
  }
  if (trimmed.length > 500) {
    throw new Error('Message must be at most 500 characters.');
  }
  return trimmed;
}

/**
 * Fetches active crops and open batches with available inventory > 0.
 * Returns only the fields needed for the Gemini prompt; no sensitive data.
 */
async function fetchContext(): Promise<{
  crops: ICropDocument[];
  batches: IBatchDocument[];
}> {
  // Active crops only (isActive === true)
  const crops: ICropDocument[] = await CropModel.find({ isActive: true })
    .select('name category image season description')
    .lean();

  // Open batches with availableKg > 0; limit to a reasonable number for the prompt
  const batches: IBatchDocument[] = await BatchModel.find({
    status: 'open',
    availableKg: { $gt: 0 },
  })
    .select(
      'cropName category title description district harvestDate totalKg availableKg pricePerKg deliveryCharge operatorName farmName'
    )
    .limit(12)
    .lean();

  return { crops, batches };
}

/**
 * Builds the system prompt + user prompt for the Gemini Harvest Assistant.
 * Uses only verified database information as recommendation context.
 * Treats user input and database text as untrusted.
 */
function buildPrompt(message: string, crops: ICropDocument[], batches: IBatchDocument[]): string {
  // System instruction — KrishiHaat-focused, stays on topic
  let system = `You are a KrishiHaat Harvest Assistant. Help buyers with questions about available harvest batches, crop availability, districts, prices, and related pre-order questions. Stay on topic. Provide clear, helpful answers based on the data below. If the answer is not in the data, say you cannot answer rather than making anything up.`;

  // Crop summary
  const cropLines = crops.map(
    (c) =>
      `- ${c.name} (${c.category}): ${c.description || 'no description'}${
        c.season ? `, season: ${c.season}` : ''
      }${c.image ? `, image: ${c.image}` : ''}`
  );
  const cropSection = cropLines.length > 0 ? 'CROP LIST:\n' + cropLines.join('\n') + '\n' : '';

  // Batch summary — only open batches with available kg > 0
  const batchLines = batches.map(
    (b) =>
      `- ${b.title} — ${b.cropName}, ${b.district}. ` +
      `Price: BDT ${b.pricePerKg}/kg, Available: ${b.availableKg}/${b.totalKg} kg. ` +
      `Harvest: ${b.harvestDate.toISOString().split('T')[0]}. ` +
      `Delivery charge: BDT ${b.deliveryCharge}/order. ` +
      `Farm: ${b.farmName}.`
  );
  const batchSection = batchLines.length > 0 ? 'OPEN BATCHES:\n' + batchLines.join('\n') + '\n' : '';

  // Message from the buyer
  const userSection = `BUYER QUESTION: ${message}`;

  return [
    system,
    cropSection,
    batchSection,
    userSection,
  ]
    .filter((s) => s.length > 0)
    .join('\n');
}

/**
 * Calls the Google @google/genai SDK v3 and returns the generated response text.
 * Uses the documented v3 API: GoogleGenAI + ai.models.generateContent().
 * Reads the API key from the typed environment configuration (env.geminiApiKey).
 * Returns the plain text response; errors are wrapped for the caller.
 */
import { GoogleGenAI } from '@google/genai';

async function callGemini(textPrompt: string): Promise<string> {
  // @google/genai v3 SDK — GoogleGenAI initializer (reads key from env)
  const apiKey = env.geminiApiKey;
  if (!apiKey || apiKey.trim() === '') {
    throw new Error('Gemini API key is not configured.');
  }

  const ai = new GoogleGenAI({ apiKey });

  // Generate content using the flash model; contents is the user prompt.
  const result = await ai.models.generateContent({
    model: 'gemini-3.8-flash',
    contents: textPrompt,
  });

  // Extract generated text from the response.
  // The installed v3.12.0 SDK supports result.text as the documented text property.
  // Use the native type directly without assertions.
  let generatedText = result.text?.trim() || '';

  if (!generatedText) {
    throw new Error('Gemini returned no generated text.');
  }

  return generatedText;
}

/**
 * Determines a stable, non-sensitive failure category for logging.
 * Only used for sanitized diagnostics — never exposed to clients.
 */
function classifyError(lower: string, error: Error): string {
  const e = error as { status?: number };
  const http = typeof e.status === 'number' ? e.status : undefined;
  if (http === 429 || lower.includes('quota') || lower.includes('resource_exhausted')) {
    return 'rate_limit';
  }
  if (
    http === 503 ||
    lower.includes('api key') ||
    lower.includes('authentication') ||
    lower.includes('not configured') ||
    lower.includes('unavailable')
  ) {
    return 'unavailable';
  }
  if (lower.includes('must be') || lower.includes('non-empty')) {
    return 'validation';
  }
  return 'internal';
}

/**
 * Main service function: processes a buyer message and returns the Gemini response.
 *
 * Steps:
 * 1. Validate the message (non-empty, max 500 chars).
 * 2. Fetch active crops and open batches with available inventory.
 * 3. Build the system prompt + user prompt using only verified DB data.
 * 4. Call Gemini @google/genai gemini-3.8-flash.
 * 5. Return the generated response text or a classified error.
 *
 * This service never performs Mongoose writes; all reads are
 * read-only via .find().lean().
 *
 * Error categories (AIErrorCategory) are assigned based on the nature of the
 * failure and are stable — the controller maps them to HTTP status codes
 * without needing to match error-message keywords.
 */
export async function getAIResponse(
  message: string
): Promise<AIServiceResult> {
  try {
    // 1. Validate message
    const sanitised = validateMessage(message);

    // 2. Fetch context from DB (read-only)
    const { crops, batches } = await fetchContext();

    // 3. Build prompt
    const prompt = buildPrompt(sanitised, crops, batches);

    // 4. Call Gemini
    const responseText = await callGemini(prompt);

    // 5. Return success
    return { success: true, response: responseText };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const lower = msg.toLowerCase();

    // Sanitized server-side diagnostics: never log the API key, auth headers,
    // or full request bodies — only the failure category and safe status text.
    console.error(
      `[ai] Gemini provider failure — category: %s, status: %s, message: %s`,
      classifyError(lower, error as Error),
      (error as { status?: number })?.status ?? 'unknown',
      lower.slice(0, 200)
    );

    // Prefer structured SDK error properties when they are available.
    // The installed @google/genai v3.12.0 surfaces the HTTP status on the
    // thrown error object (error.status) and, for this provider, also embeds
    // a JSON body in error.message with error.code and error.status. These
    // are inspected first so classification does not depend solely on text.
    let httpStatus: number | undefined;
    let providerCode: number | undefined;
    let providerStatus: string | undefined;

    if (error instanceof Error) {
      const candidate = error as { status?: unknown };
      if (typeof candidate.status === 'number') {
        httpStatus = candidate.status;
      }

      // error.message may be a JSON string such as:
      // {"error":{"code":503,"message":"...","status":"UNAVAILABLE"}}
      try {
        const parsed: unknown = JSON.parse(msg);
        if (
          typeof parsed === 'object' &&
          parsed !== null &&
          'error' in parsed &&
          typeof (parsed as { error?: unknown }).error === 'object' &&
          (parsed as { error?: unknown }).error !== null
        ) {
          const errObj = (parsed as { error: Record<string, unknown> }).error;
          if (typeof errObj['code'] === 'number') {
            providerCode = errObj['code'];
          }
          if (typeof errObj['status'] === 'string') {
            providerStatus = errObj['status'];
          }
          if (httpStatus === undefined && typeof errObj['code'] === 'number') {
            httpStatus = errObj['code'];
          }
        }
      } catch {
        // message is not JSON; fall back to text-based checks below.
      }
    }

    // Quota / rate limit -> rate_limit (429).
    if (
      httpStatus === 429 ||
      providerCode === 429 ||
      providerStatus === 'RESOURCE_EXHAUSTED' ||
      lower.includes('quota') ||
      lower.includes('resource_exhausted')
    ) {
      return {
        success: false,
        category: 'rate_limit',
        message:
          'AI service is temporarily unavailable. This may be because the Gemini free-tier usage limit has been reached. Please try again later or contact support.',
      };
    }

    // Provider unavailable / high demand / configuration / authentication -> unavailable (503).
    if (
      httpStatus === 503 ||
      providerCode === 503 ||
      providerStatus === 'UNAVAILABLE' ||
      lower.includes('api key') ||
      lower.includes('authentication') ||
      lower.includes('not configured') ||
      lower.includes('unavailable')
    ) {
      return {
        success: false,
        category: 'unavailable',
        message:
          'AI service temporarily unavailable. Please try again later or contact support.',
      };
    }

    // Validation / prompt errors (should not happen as caller validates first)
    if (lower.includes('must be') || lower.includes('non-empty')) {
      return {
        success: false,
        category: 'validation',
        message: msg,
      };
    }

    // Unexpected / other provider errors -> internal category
    return {
      success: false,
      category: 'internal',
      message:
        'An unexpected error occurred while processing your request. Please try again.',
    };
  }
}

/**
 * Convenience: wraps getAIResponse for callers that only need the response text.
 * Throws if the call fails; the controller may choose to return 500/400.
 */
export async function getAIResponseText(message: string): Promise<string> {
  const result = await getAIResponse(message);

  if (!result.success) {
    throw new Error(result.message);
  }
  return result.response;
}