import dotenv from 'dotenv';

dotenv.config();

export interface EnvConfig {
  port: number;
  mongodbUri: string;
  corsAllowedOrigins: string[];
}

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

function parseCorsOrigins(rawOrigins: string | undefined): string[] {
  if (!rawOrigins || rawOrigins.trim() === '') {
    throw new Error('Missing required environment variable: CORS_ALLOWED_ORIGINS');
  }

  const origins = rawOrigins
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  if (origins.length === 0) {
    throw new Error(
      'Invalid CORS_ALLOWED_ORIGINS environment variable. Provide at least one comma-separated origin.'
    );
  }

  return origins;
}

function loadEnv(): EnvConfig {
  const errors: string[] = [];

  let port = 0;
  let mongodbUri = '';
  let corsAllowedOrigins: string[] = [];

  try {
    port = parsePort(process.env.PORT);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }

  try {
    mongodbUri = parseMongoUri(process.env.MONGODB_URI);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }

  try {
    corsAllowedOrigins = parseCorsOrigins(process.env.CORS_ALLOWED_ORIGINS);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }

  if (errors.length > 0) {
    throw new Error(`Environment validation failed:\n- ${errors.join('\n- ')}`);
  }

  return {
    port,
    mongodbUri,
    corsAllowedOrigins,
  };
}

export const env: EnvConfig = loadEnv();
