import { Buffer } from 'node:buffer';
import { parseStrictJsonBytes } from '../../src/contracts/strict-json.ts';
import { hydrogenModel } from './antigravity-sdk-fixture.mjs';
import { managedTurn, maxTurnBytes, readManagedOutput } from './managed-turn.mjs';

const turn = managedTurn('review', undefined, 'carbon');

// A request descriptor for the offline fixture. The module cannot send it.
export const hydrogenApiReviewRequest = Object.freeze({
  method: 'POST',
  path: '/v1beta/models/' + hydrogenModel + ':generateContent',
  body: JSON.stringify({
    contents: [{ role: 'user', parts: [{ text: turn.prompt }] }],
    generationConfig: {
      candidateCount: 1,
      maxOutputTokens: 256,
      thinkingConfig: { thinkingLevel: 'LOW', includeThoughts: false },
      responseMimeType: 'application/json',
      responseJsonSchema: turn.schema,
    },
  }),
});

const responseFields = new Set(['candidates', 'modelVersion', 'usageMetadata', 'responseId', 'modelStatus', 'promptFeedback']);
const candidateFields = new Set(['content', 'finishReason', 'index', 'safetyRatings', 'tokenCount', 'avgLogprobs']);

export function readHydrogenApiReview(status, bytes) {
  if (status !== 200 || !Buffer.isBuffer(bytes) || !bytes.length || bytes.length > maxTurnBytes) {
    throw new Error('Hydrogen API review response rejected.');
  }
  const reply = parseStrictJsonBytes(bytes);
  if (reply?.modelVersion !== hydrogenModel || Object.keys(reply).some(key => !responseFields.has(key)) ||
      reply.promptFeedback?.blockReason !== undefined || !Array.isArray(reply.candidates) || reply.candidates.length !== 1) {
    throw new Error('Hydrogen API review envelope rejected.');
  }
  const [candidate] = reply.candidates;
  const content = candidate?.content;
  if (candidate?.finishReason !== 'STOP' || Object.keys(candidate).some(key => !candidateFields.has(key)) ||
      content?.role !== 'model' || !Array.isArray(content.parts) || content.parts.length !== 1) {
    throw new Error('Hydrogen API review candidate rejected.');
  }
  const [part] = content.parts;
  if (typeof part?.text !== 'string' || Object.keys(part).length !== 1) {
    throw new Error('Hydrogen API review must return one text part.');
  }
  return readManagedOutput(turn, Buffer.from(part.text));
}
