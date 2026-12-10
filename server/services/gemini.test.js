import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import {
  createGeminiService,
  GeminiServiceError,
  GEMINI_MODEL,
} from './gemini.js';

const StructuredValueSchema = z.object({ count: z.number().int() });

test('Gemini service requests structured JSON and validates the response', async () => {
  let request;
  const service = createGeminiService({
    apiKey: 'test-key',
    client: {
      models: {
        async generateContent(parameters) {
          request = parameters;
          return { text: '{"count":3}' };
        },
      },
    },
  });

  assert.deepEqual(
    await service.generateStructured('Return a count.', StructuredValueSchema),
    { count: 3 },
  );
  assert.equal(request.model, GEMINI_MODEL);
  assert.equal(request.config.responseMimeType, 'application/json');
  assert.ok(request.config.abortSignal instanceof AbortSignal);
});

test('Gemini service retries once after invalid JSON', async () => {
  let attempts = 0;
  const service = createGeminiService({
    apiKey: 'test-key',
    client: {
      models: {
        async generateContent() {
          attempts += 1;
          return { text: attempts === 1 ? 'not-json' : '{"count":4}' };
        },
      },
    },
  });

  assert.deepEqual(
    await service.generateStructured('Return a count.', StructuredValueSchema),
    { count: 4 },
  );
  assert.equal(attempts, 2);
});

test('Gemini service reports missing key as a typed error without making a request', async () => {
  const service = createGeminiService({ apiKey: '' });

  await assert.rejects(
    service.generateStructured('Return a count.', StructuredValueSchema),
    (error) => error instanceof GeminiServiceError && error.code === 'API_KEY_MISSING',
  );
});
