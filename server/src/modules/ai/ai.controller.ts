import type { Request, Response } from 'express';
import { getAIResponse, type AIServiceResult } from './ai.service.js';

function handleControllerError(res: Response): void {
  // Unexpected failures never expose internal exception messages, stack
  // traces, provider details, or secrets. Follows the project envelope
  // { success: false, message } with a generic user-safe message.
  res.status(500).json({
    success: false,
    message: 'An unexpected error occurred. Please try again.',
  });
}

/**
 * POST /api/ai/chat
 * KrishiHaat Harvest Assistant chat — buyer-facing.
 * Reads message from request body, validates, calls AI service,
 * returns the generated response in the established envelope.
 */
export async function chatController(
  req: Request,
  res: Response
): Promise<void> {
  try {
    // Validate that body is an object and message is a string
    if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
      res.status(400).json({
        success: false,
        message: 'Request body must be a JSON object with a "message" field.',
      });
      return;
    }

    const body = req.body as Record<string, unknown>;
    if (typeof body['message'] !== 'string') {
      res.status(400).json({
        success: false,
        message: 'Message field is required and must be a string.',
      });
      return;
    }

    // Trim once and validate the trimmed length; the service applies the
    // identical rule, so the 500-character limit and empty/whitespace
    // rejection are defined in exactly one place semantically.
    const message = body['message'].trim();

    // Enforce 500-character maximum (matching service validation)
    if (message.length === 0) {
      res.status(400).json({
        success: false,
        message: 'Message must be non-empty.',
      });
      return;
    }
    if (message.length > 500) {
      res.status(400).json({
        success: false,
        message: 'Message must be at most 500 characters.',
      });
      return;
    }

    // Call the AI service — result is the exported discriminated union,
    // narrowed below without assertions.
    const serviceResult = await getAIResponse(message);

    if (serviceResult.success) {
      // Return success response with generated text
      res.status(200).json({
        success: true,
        data: { response: serviceResult.response },
      });
      return;
    }

    // Service-level failure — map the explicit category to HTTP status code.
    // No fragile message-keyword matching; use the stable category.
    let statusCode = 500;
    let displayMessage = serviceResult.message;

    switch (serviceResult.category) {
      case 'rate_limit':
        statusCode = 429;
        break;
      case 'unavailable':
        statusCode = 503;
        break;
      case 'validation':
        statusCode = 400;
        break;
      case 'internal':
      default:
        statusCode = 500;
        break;
    }

    // Always show the service-supplied, user-safe message so the controller
    // never replaces an improved quota/free-tier message with a stale default.
    res.status(statusCode).json({
      success: false,
      message: displayMessage,
    });
  } catch {
    handleControllerError(res);
  }
}