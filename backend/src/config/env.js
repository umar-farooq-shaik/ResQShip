import dotenv from 'dotenv';
import { z } from 'zod';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const envSchema = z.object({
  PORT: z.coerce.number().default(4000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  FRONTEND_ORIGIN: z.string().default('http://localhost:5173'),
  SUPABASE_URL: z.string().optional().default(''),
  SUPABASE_ANON_KEY: z.string().optional().default(''),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional().default(''),
  TMS_BASE_URL: z.string().url().default('https://d2fx6o52qv8n2b.cloudfront.net'),
  TMS_API_KEY: z.string().optional().default(''),
  TMS_WEBHOOK_SECRET: z.string().optional().default(''),
  GEMINI_API_KEY: z.string().optional().default(''),
  ENABLE_EVAL_API: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toLowerCase() === 'true' : Boolean(v)),
    z.boolean().default(false)
  ),
  PII_ENCRYPTION_KEY: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z
      .string()
      .length(64)
      .default('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef')
  ),
});

export const env = envSchema.parse(process.env);
