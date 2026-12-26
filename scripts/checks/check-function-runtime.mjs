#!/usr/bin/env node
/**
 * Build guard — every Netlify Function must run on the modern (v2) runtime.
 *
 * The classic runtime is AWS Lambda, which caps the combined size of a
 * function's environment variables at 4 KB. This site's function-scoped
 * variables (the Firebase service-account key, the SendFox and Resend tokens,
 * the Netlify database URL, ...) exceed that, so AWS refuses to create the
 * function and the deploy dies with "Your environment variables exceed the
 * 4KB limit imposed by AWS Lambda". Netlify's modern runtime is not AWS Lambda
 * and has no such limit.
 *
 * A function lands on the modern runtime when its module has a default export
 * and no `handler` export. This check fails the build when a function is
 * written in the classic `exports.handler` shape, so the problem surfaces
 * here — with a readable message — instead of during the deploy.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FUNCTIONS_DIR = path.join(ROOT, 'netlify', 'functions');
const SOURCE_EXTENSIONS = new Set(['.js', '.mjs', '.ts', '.mts']);

// `exports.handler = …`, `module.exports.handler = …`, `export const handler = …`,
// `export function handler() {}` and `export { handler }`.
const CLASSIC_HANDLER_EXPORT =
  /(?:^|[\s;])(?:module\.)?exports\.handler\b|export\s+(?:const|let|var|async\s+function|function)\s+handler\b|export\s*\{[^}]*\bhandler\b[^}]*\}/;
const DEFAULT_EXPORT = /(?:^|[\s;])export\s+default\b/;

const stripComments = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

/** Lists the function source files (files directly in netlify/functions). */
export function listFunctionSources(dir = FUNCTIONS_DIR) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name)))
    .map((entry) => path.join(dir, entry.name))
    .sort();
}

/** Returns the reasons a function would still land on the classic runtime. */
export function classicRuntimeReasons(source) {
  const code = stripComments(source);
  const reasons = [];
  if (CLASSIC_HANDLER_EXPORT.test(code)) reasons.push('exports a `handler`');
  if (!DEFAULT_EXPORT.test(code)) reasons.push('has no default export');
  return reasons;
}

/** Returns the function files that would still land on the classic runtime. */
export function findClassicRuntimeFunctions(dir = FUNCTIONS_DIR) {
  return listFunctionSources(dir)
    .map((file) => ({ file, reasons: classicRuntimeReasons(fs.readFileSync(file, 'utf8')) }))
    .filter((entry) => entry.reasons.length > 0);
}

const isMain = process.argv[1] ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false;

if (isMain) {
  const offenders = findClassicRuntimeFunctions();
  if (offenders.length > 0) {
    console.error('[function-runtime] These functions would run on the classic (AWS Lambda) runtime:');
    for (const { file, reasons } of offenders) {
      console.error(`[function-runtime]   ${path.relative(ROOT, file)} — ${reasons.join(', ')}`);
    }
    console.error(
      '[function-runtime] The classic runtime caps environment variables at 4 KB, which this site exceeds.\n' +
        '[function-runtime] Export the handler as `export default` (see netlify/functions/lib/lambda-compat.mjs) instead.',
    );
    process.exit(1);
  }

  console.log(`[function-runtime] ${listFunctionSources().length} function(s) on the modern runtime`);
}