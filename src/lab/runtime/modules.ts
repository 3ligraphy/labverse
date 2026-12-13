/**
 * A tiny CommonJS module system for the student's files (already compiled by Sucrase).
 * Paths look like 'App.tsx', 'components/Card.tsx', 'app/index.tsx'.
 */
export class LabError extends Error {
  hint?: string;
  constructor(message: string, hint?: string) {
    super(message);
    this.name = 'LabError';
    this.hint = hint;
  }
}

import { createLoopGuard, PREVIEW_ENV } from '../engine/guard.ts';
import { PACKAGE_NAMES, googleFontsModule } from './packages.tsx';
import { localStoragePolyfill } from './storage.ts';

/**
 * The EXPO_PUBLIC_ variables of the project's .env file (Expo puts exactly these into the app; other variables stay
 * on the computer). `KEY=value`, quotes optional, # comments ignored.
 */
export function expoEnv(files: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of ['.env', '.env.local']) {
    for (const line of (files[name] ?? '').split(/\r?\n/)) {
      const m = /^\s*(EXPO_PUBLIC_[A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  return out;
}

export type Builtins = Record<string, unknown>;

const EXTENSIONS = ['', '.tsx', '.ts', '.jsx', '.js', '.json', '/index.tsx', '/index.ts', '/index.jsx', '/index.js'];
const own = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

function dirname(path: string) {
  const i = path.lastIndexOf('/');
  return i === -1 ? '' : path.slice(0, i);
}

function join(base: string, relative: string) {
  const parts = base ? base.split('/') : [];
  for (const segment of relative.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') parts.pop();
    else parts.push(segment);
  }
  return parts.join('/');
}

let lineOffset: number | undefined;
/** How many lines `new Function` adds before the body in this JS engine (2 in Chrome, varies elsewhere). */
export function functionLineOffset(): number {
  if (lineOffset !== undefined) return lineOffset;
  try {
    new Function('throw new Error("probe")\n//# sourceURL=lab:///__probe')();
  } catch (error) {
    const m = /lab:\/\/\/__probe:(\d+)/.exec(String((error as Error).stack ?? ''));
    lineOffset = m ? Number(m[1]) - 1 : 2;
  }
  return lineOffset ?? 2;
}

/** Where an error happened in the student's own files (1-based line in their code), if we can tell. */
export function locate(error: unknown): { file: string; line: number; column: number } | null {
  const stack = error instanceof Error ? String(error.stack ?? '') : '';
  const m = /lab:\/\/\/([^\s:()]+):(\d+):(\d+)/.exec(stack);
  if (!m || m[1] === '__probe') return null;
  return { file: m[1], line: Math.max(1, Number(m[2]) - functionLineOffset()), column: Number(m[3]) };
}

/**
 * Browsers have global `Text` and `Image` classes (DOM nodes). Without this, forgetting
 * `import { Text } from 'react-native'` would silently use the DOM class and fail with a confusing
 * "Class constructor Text cannot be invoked" error. Student code gets these names shadowed instead.
 */
function missingImport(name: string) {
  const Missing = () => {
    throw new LabError(`${name} is not defined.`, `Did you import ${name}? e.g. import { ${name} } from 'react-native';`);
  };
  Missing.displayName = `Missing${name}`;
  return Missing;
}
const SHADOWED = ['Text', 'Image'] as const;

/**
 * Test runs (Lab 07): `globals` are extra names every file sees (describe, test, expect, jest…); `mock` is asked first
 * for every import, so `jest.mock('expo-camera', …)` can hand a fake package to the files under test.
 */
export type ModuleOptions = {
  globals?: Record<string, unknown>;
  mock?: (spec: string, from: string) => { found: true; value: unknown } | { found: false };
};

export function createModuleSystem(builtins: Builtins, files: Record<string, string>, options: ModuleOptions = {}) {
  const cache = new Map<string, { exports: Record<string, unknown> }>();
  const shadows = SHADOWED.map(missingImport);
  // stops a loop that never ends (see compile.ts) instead of freezing the preview
  const loopGuard = createLoopGuard((line) => new LabError(`The loop on line ${line} never stopped, so it was halted.`, 'Check its condition: something inside the loop must change so the condition becomes false.'));
  const process = { env: { ...PREVIEW_ENV, ...expoEnv(files) } };

  function resolveFile(from: string, spec: string): string | null {
    const target = spec.startsWith('@/') ? spec.slice(2) : spec.startsWith('/') ? spec.slice(1) : join(dirname(from), spec);
    // '@/x' is the project root in the Expo template and src/ with "paths": { "@/*": ["src/*"] }: try both
    const bases = spec.startsWith('@/') ? [target, `src/${target}`] : [target];
    for (const base of bases) for (const ext of EXTENSIONS) if (own(files, base + ext)) return base + ext;
    return null;
  }

  function requireFrom(from: string) {
    return (spec: string): unknown => {
      const mocked = options.mock?.(spec, from);
      if (mocked?.found) return mocked.value;
      if (own(builtins, spec)) return builtins[spec];
      if (/\.(css|scss|sass)$/.test(spec)) return {};
      if (spec.startsWith('@expo-google-fonts/')) return googleFontsModule();
      if (/^(\.|\/|@\/)/.test(spec)) {
        const file = resolveFile(from, spec);
        if (file) return load(file);
        throw new LabError(`Cannot find '${spec}' (imported in ${from}).`, 'Check the file name and that the path starts with ./');
      }
      throw new LabError(`The package '${spec}' isn't available in this lab.`, `You can import from: ${PACKAGE_NAMES.join(', ')}.`);
    };
  }

  function load(path: string): Record<string, unknown> {
    const hit = cache.get(path);
    if (hit) return hit.exports;
    const code = files[path];
    if (code === undefined) throw new LabError(`The file '${path}' doesn't exist.`);
    const module = { exports: {} as Record<string, unknown> };
    cache.set(path, module);
    try {
      run(path, code, module);
    } catch (error) {
      // a file that failed is not kept half-loaded: loading it again (React renders twice after an error) must show
      // the same error, not an empty module ("… must export default a component")
      cache.delete(path);
      throw error;
    }
    return module.exports;
  }

  function run(path: string, code: string, module: { exports: Record<string, unknown> }) {
    // `localStorage`: the sandboxed preview has none; this is the one `import 'expo-sqlite/localStorage/install'` adds on a phone
    // `__DEV__`: true, like an app started with `npx expo start` (in Expo Go or a development build)
    const names = Object.keys(options.globals ?? {});
    const factory = new Function('require', 'module', 'exports', '__labLoop', 'process', 'localStorage', '__DEV__', ...SHADOWED, ...names, `${code}\n//# sourceURL=lab:///${path}`);
    factory(requireFrom(path), module, module.exports, loopGuard, process, localStoragePolyfill, true, ...shadows, ...names.map((n) => options.globals![n]));
  }

  return {
    load,
    /** require a file relative to the project root, e.g. requireFile('app/index') */
    requireFile(spec: string) {
      const file = resolveFile('', spec);
      return file ? load(file) : null;
    },
  };
}
