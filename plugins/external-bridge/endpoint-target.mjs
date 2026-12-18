import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

export const unavailable = () => new Error('Private bridge endpoint unavailable.');

function privateOwner(stat, mode) {
  return typeof process.getuid === 'function' && stat.uid === process.getuid() && (stat.mode & 0o777) === mode;
}

function privateFile(path, maxBytes) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || !privateOwner(stat, 0o600) || stat.size > maxBytes) throw unavailable();
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

function privateDir(path) {
  const stat = lstatSync(dirname(path));
  if (!stat.isDirectory() || !privateOwner(stat, 0o700)) throw unavailable();
}

export function sidecarTarget(endpointPath) {
  try {
    if (typeof endpointPath !== 'string' || !isAbsolute(endpointPath)) throw unavailable();
    privateDir(endpointPath);
    const { socketPath, tokenPath } = JSON.parse(privateFile(endpointPath, 8192));
    if (!isAbsolute(socketPath) || tokenPath !== join(dirname(endpointPath), 'bridge.token')) throw unavailable();
    privateDir(socketPath);
    const socket = lstatSync(socketPath);
    if (!socket.isSocket() || !privateOwner(socket, 0o600)) throw unavailable();
    const token = privateFile(tokenPath, 256).trim();
    if (!/^[A-Za-z0-9_-]{32,256}$/.test(token)) throw unavailable();
    return { socketPath, token };
  } catch { throw unavailable(); }
}
