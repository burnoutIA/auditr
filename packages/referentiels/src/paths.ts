import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

export const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url));
export const SOURCES_DIR = join(PKG_ROOT, 'sources');
export const DATA_DIR = join(PKG_ROOT, 'data');
