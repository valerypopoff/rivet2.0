import { createHash } from 'node:crypto';

// Preserve the existing JSON byte representation used by stored qualification receipts.
export const qualificationHash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
