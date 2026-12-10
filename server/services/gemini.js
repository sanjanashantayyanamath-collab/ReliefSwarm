import 'dotenv/config';
import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';

export const GEMINI_MODEL = 'gemini-2.5-flash';
const GENERATION_TIMEOUT_MS = 8000;

export class GeminiServiceError extends Error {
  constructor(message, code, cause) {
    super(message, { cause });
    this.name = 'GeminiServiceError';
    this.code = code;
  }
}

function toResponseJsonSchema(schema) {
  const jsonSchema = z.toJSONSchema(schema);
  const { $schema: _schemaVersion, ...responseSchema } = jsonSchema;
  return responseSchema;
}

export function createGeminiService({
  apiKey = process.env.GEMINI_API_KEY,
  client,
  timeoutMs = GENERATION_TIMEOUT_MS,
} = {}) {
  let googleClient = client;

  return {
    async generateStructured(prompt, zodSchema) {
      if (!googleClient && !apiKey) {
        throw new GeminiServiceError(
          'Gemini API key is not configured.',
          'API_KEY_MISSING',
        );
      }

      if (!googleClient) {
        googleClient = new GoogleGenAI({
          apiKey,
          httpOptions: { timeout: timeoutMs },
        });
      }

      const responseJsonSchema = toResponseJsonSchema(zodSchema);
      let lastError;

      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const response = await googleClient.models.generateContent({
            model: GEMINI_MODEL,
            contents: `${prompt}\nReturn only JSON matching this schema:\n${
              JSON.stringify(responseJsonSchema)
            }`,
            config: {
              abortSignal: AbortSignal.timeout(timeoutMs),
              httpOptions: { timeout: timeoutMs },
              responseJsonSchema,
              responseMimeType: 'application/json',
              temperature: 0.2,
            },
          });

          if (typeof response.text !== 'string' || response.text.trim() === '') {
            throw new Error('Gemini returned an empty response.');
          }

          return zodSchema.parse(JSON.parse(response.text));
        } catch (error) {
          lastError = error;
        }
      }

      const code = lastError?.name === 'TimeoutError'
        || lastError?.name === 'AbortError'
        ? 'REQUEST_TIMEOUT'
        : 'GENERATION_FAILED';
      throw new GeminiServiceError(
        'Gemini structured generation failed after two attempts.',
        code,
        lastError,
      );
    },
  };
}

const geminiService = createGeminiService();

export function generateStructured(prompt, zodSchema) {
  return geminiService.generateStructured(prompt, zodSchema);
}
