import { mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Keep fixtures out of the package tree. The proxy canonicalizes its parent and
// reserves a 32-hex nonce; do not fall back to a different, shared temp root.
const base = await realpath(tmpdir());
export const makeParent = (prefix = 'p') => mkdtemp(join(base, prefix));
const example = join(base, 'pXXXXXX', 'mp-' + '0'.repeat(32), 's');
export const skipSocket = Buffer.byteLength(example) > 103 && 'use a shorter TMPDIR for the 103-byte Unix socket limit';
