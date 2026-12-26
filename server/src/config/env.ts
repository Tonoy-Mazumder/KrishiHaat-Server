import dotenv from 'dotenv';

dotenv.config();

export interface EnvConfig {
  port: number;
  mongodbUri: string;
  corsAllowedOrigins: string[];
  betterAuthSecret: string;
  betterAuthUrl: string;
  trustedOrigins: string[];
  googleClientId: string;
  googleClientSecret: string;
  jwtSecret: string;
  geminiApiKey: string;
}

const MIN_SECRET_LENGTH = 32;

function parsePort(rawPort: string | undefined): number {
  if (!rawPort || rawPort.trim() === '') {
    throw new Error('Missing required environment variable: PORT');
  }

  const parsed = Number(rawPort.trim());
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(
      `Invalid PORT environment variable "${rawPort}". Expected an integer between 1 and 65535.`
    );
  }

  return parsed;
}

function parseMongoUri(rawUri: string | undefined): string {
  if (!rawUri || rawUri.trim() === '') {
    throw new Error('Missing required environment variable: MONGODB_URI');
  }

  const trimmed = rawUri.trim();
  if (!trimmed.startsWith('mongodb://') && !trimmed.startsWith('mongodb+srv://')) {
    throw new Error(
      'Invalid MONGODB_URI environment variable. Must start with "mongodb://" or "mongodb+srv://".'
    );
  }

  return trimmed;
}

function parseHttpUrl(name: string, rawValue: string | undefined): string {
  if (!rawValue || rawValue.trim() === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  const trimmed = rawValue.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Unsupported protocol');
    }
    return trimmed;
  } catch {
    throw new Error(
      `Invalid ${name} environment variable. Expected a valid http:// or https:// URL.`
    );
  }
}

function parseOriginList(name: string, rawValue: string | undefined): string[] {
  if (!rawValue || rawValue.trim() === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  const origins = rawValue
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  if (origins.length === 0) {
    throw new Error(
      `Invalid ${name} environment variable. Provide at least one comma-separated URL.`
    );
  }

  for (const origin of origins) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Unsupported protocol');
      }
    } catch {
      throw new Error(
        `Invalid ${name} environment variable. Each origin must be a valid http:// or https:// URL.`
      );
    }
  }

  return origins;
}

function parseSecret(name: string, rawValue: string | undefined): string {
  if (!rawValue || rawValue.trim() === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  const trimmed = rawValue.trim();
  if (trimmed.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `Invalid ${name} environment variable. Secret must be at least ${MIN_SECRET_LENGTH} characters long.`
    );
  }

  return trimmed;
}

function parseRequiredString(name: string, rawValue: string | undefined): string {
  if (!rawValue || rawValue.trim() === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return rawValue.trim();
}

function collectError(errors: string[], fn: () => void): void {
  try {
    fn();
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
}

function loadEnv(): EnvConfig {
  const errors: string[] = [];

  let port = 0;
  let mongodbUri = '';
  let corsAllowedOrigins: string[] = [];
  let betterAuthSecret = '';
  let betterAuthUrl = '';
  let trustedOrigins: string[] = [];
  let googleClientId = '';
  let googleClientSecret = '';
  let jwtSecret = '';
  let geminiApiKey = '';

  collectError(errors, () => {
    port = parsePort(process.env.PORT);
  });
  collectError(errors, () => {
    mongodbUri = parseMongoUri(process.env.MONGODB_URI);
  });
  collectError(errors, () => {
    corsAllowedOrigins = parseOriginList('CORS_ALLOWED_ORIGINS', process.env.CORS_ALLOWED_ORIGINS);
  });
  collectError(errors, () => {
    betterAuthSecret = parseSecret('BETTER_AUTH_SECRET', process.env.BETTER_AUTH_SECRET);
  });
  collectError(errors, () => {
    betterAuthUrl = parseHttpUrl('BETTER_AUTH_URL', process.env.BETTER_AUTH_URL);
  });
  collectError(errors, () => {
    trustedOrigins = parseOriginList('TRUSTED_ORIGINS', process.env.TRUSTED_ORIGINS);
  });
  collectError(errors, () => {
    googleClientId = parseRequiredString('GOOGLE_CLIENT_ID', process.env.GOOGLE_CLIENT_ID);
  });
  collectError(errors, () => {
    googleClientSecret = parseRequiredString('GOOGLE_CLIENT_SECRET', process.env.GOOGLE_CLIENT_SECRET);
  });
  collectError(errors, () => {
    jwtSecret = parseSecret('JWT_SECRET', process.env.JWT_SECRET);
  });
  collectError(errors, () => {
    geminiApiKey = parseRequiredString('GEMINI_API_KEY', process.env.GEMINI_API_KEY);
  });

  if (errors.length > 0) {
    throw new Error(`Environment validation failed:\n- ${errors.join('\n- ')}`);
  }

  return {
    port,
    mongodbUri,
    corsAllowedOrigins,
    betterAuthSecret,
    betterAuthUrl,
    trustedOrigins,
    googleClientId,
    googleClientSecret,
    jwtSecret,
    geminiApiKey,
  };
}

export const env: EnvConfig = loadEnv();
