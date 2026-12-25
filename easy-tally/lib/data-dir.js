import fs from 'fs';
import path from 'path';
import { AsyncLocalStorage } from 'node:async_hooks';

const als = new AsyncLocalStorage();

/** @type {string | null} */
let baseDir = null;

const SUBDIRS = ['bills', 'clients', 'templates', 'products', 'expenses', 'recurring', 'receipts', 'profiles', 'purchases', 'trash', 'backups'];

export function initBaseDataDir(dir) {
  baseDir = dir;
  ensureTree(dir);
}

export function getDataDir() {
  return als.getStore() || baseDir;
}

export function ensureTree(dir) {
  if (!dir) return;
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  for (const name of SUBDIRS) {
    const p = path.join(dir, name);
    if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
  }
}

export function workspaceSlugFromHeader(req) {
  const raw = req.headers['x-practiq-workspace-slug'];
  if (!raw || typeof raw !== 'string') return '';
  return raw.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 80);
}

export function workspaceMiddleware(req, res, next) {
  const slug = workspaceSlugFromHeader(req);
  let dir = baseDir;
  if (slug && baseDir) {
    dir = path.join(baseDir, 'workspaces', slug);
    ensureTree(dir);
  }
  als.run(dir, () => next());
}