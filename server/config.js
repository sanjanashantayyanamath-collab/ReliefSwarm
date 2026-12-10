import 'dotenv/config';
import { z } from 'zod';

export const APP_NAME = 'ReliefSwarm';

const EnvironmentSchema = z.object({
  SUPABASE_URL: z.string().url(),
  SUPABASE_SECRET_KEY: z.string().min(1),
});

const parsedEnvironment = EnvironmentSchema.safeParse(process.env);

if (!parsedEnvironment.success) {
  const missingOrInvalid = parsedEnvironment.error.issues
    .map((issue) => issue.path.join('.'))
    .join(', ');

  throw new Error(`Invalid server environment configuration: ${missingOrInvalid}`);
}

export const config = {
  supabaseUrl: parsedEnvironment.data.SUPABASE_URL,
  supabaseSecretKey: parsedEnvironment.data.SUPABASE_SECRET_KEY,
};
