import { constants, open, realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { MAX_IMAGE_BYTES } from './contract.js';

const formats = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'], ['.gif', 'image/gif'],
]);
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const jpeg = Buffer.from([255, 216, 255]);
const inside = (root, path) => {
  const name = relative(root, path);
  return name && name !== '..' && !name.startsWith(`..${sep}`) && !isAbsolute(name);
};
const magic = (data, type) => {
  switch (type) {
    case 'image/png': return data.subarray(0, 8).equals(png);
    case 'image/jpeg': return data.subarray(0, 3).equals(jpeg);
    case 'image/gif': return ['GIF87a', 'GIF89a'].includes(data.toString('latin1', 0, 6));
    case 'image/webp': return data.length >= 12 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP';
    default: return false;
  }
};

export async function ingestWorkspaceImage(workspaceDir, { path, caption = '', groupId }) {
  if (!workspaceDir || !isAbsolute(workspaceDir)) throw new Error('This session has no workspace for Board images.');
  try {
    const root = await realpath(workspaceDir);
    const requested = resolve(workspaceDir, path);
    const outside = () => new Error('Board image must be inside this session’s workspace.');
    if (!inside(workspaceDir, requested) && !inside(root, requested)) throw outside();
    const file = await realpath(requested);
    if (!inside(root, file)) throw outside();
    const filename = basename(requested);
    const mediaType = formats.get(extname(filename).toLowerCase());
    if (!mediaType || filename.length > 200) throw new Error('Board image must be a PNG, JPEG, WebP or GIF file.');
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new Error('Board image must be a regular file.');
      if (info.size < 1 || info.size > MAX_IMAGE_BYTES) throw new Error('Board image must be 1 byte to 4 MiB.');
      // Check the opened descriptor against the still-contained path before reading any bytes.
      const current = await realpath(file);
      if (current !== file || await realpath(workspaceDir) !== root) throw outside();
      const named = await stat(current);
      if (named.ino !== info.ino || named.dev !== info.dev || info.nlink !== 1) throw outside();
      const buffer = Buffer.alloc(info.size + 1);
      let bytes = 0;
      while (bytes < buffer.length) {
        const read = await handle.read(buffer, bytes, buffer.length - bytes, bytes);
        if (!read.bytesRead) break;
        bytes += read.bytesRead;
      }
      const final = await handle.stat();
      if (bytes !== info.size || final.mtimeMs !== info.mtimeMs || final.ctimeMs !== info.ctimeMs) {
        throw new Error('Board image changed while reading; try again.');
      }
      const data = buffer.subarray(0, bytes);
      if (!magic(data, mediaType)) throw new Error('Board image signature does not match its extension.');
      return { id: randomUUID(), mediaType, filename, caption, bytes, dataBase64: data.toString('base64'), ...(groupId === undefined ? {} : { groupId }) };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error?.code || error instanceof TypeError) throw new Error('Board image could not be opened as a workspace file.');
    throw error;
  }
}
