/**
 * Runs the simulations from their TypeScript sources with what `pnpm install` has already put here (Node 22.15 or newer):
 *
 *   node --import ./sim/ts.mjs sim/<name>.ts <options>     (in packages/poker-engine)
 *
 * Node cannot do it alone: the sources import each other without extensions, and it does not translate every form of
 * TypeScript they use. So an import that is not found is tried as a `.ts` file and as a folder's index, and the
 * repository's own compiler turns each file into JavaScript as it is loaded (types are not checked; `pnpm typecheck` does).
 */
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 };

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (e) {
      if (e.code === 'ERR_MODULE_NOT_FOUND' && specifier.startsWith('.')) return next(`${specifier}.ts`, context);
      if (e.code === 'ERR_UNSUPPORTED_DIR_IMPORT') return next(`${specifier}/index.ts`, context);
      throw e;
    }
  },
  load(url, context, next) {
    if (!url.endsWith('.ts')) return next(url, context);
    const file = fileURLToPath(url);
    const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), { fileName: file, compilerOptions });
    return { format: 'module', source: outputText, shortCircuit: true };
  },
});
