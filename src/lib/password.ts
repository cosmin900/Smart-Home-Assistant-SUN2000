import { hash, verify } from '@node-rs/argon2';

// @node-rs/argon2 defaults to Argon2id with sane cost parameters and
// ships prebuilt binaries (no node-gyp) for Linux/Windows/macOS.
export async function hashPassword(password: string): Promise<string> {
  return hash(password);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}
