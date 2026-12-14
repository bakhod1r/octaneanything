// Module resolve hook used on the PORT side: the source framework's packages are
// made unresolvable, so a computed `import(name)`, a `require(name)` or a
// `createRequire(...)(absolutePathIntoNodeModules)` cannot reach React, Vue, etc.
// Installed in-thread with node:module registerHooks (it covers ESM and require);
// the older register() needs a worker thread, which the permission model forbids.
import { registerHooks } from 'node:module';

export const BLOCK_PREFIX = 'octane-anything: the port tried to import';

/** Package name of a resolved file URL/path inside node_modules, or null. */
function packageOf(url: string): string | null {
  const m = /[\\/]node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/.exec(decodeURIComponent(url));
  return m ? m[1]!.replace(/\\/g, '/') : null;
}

export function installBlockHooks(patternSources: string[]): void {
  const patterns = patternSources.map((p) => new RegExp(p));
  const blocked = (s: string) => patterns.some((re) => re.test(s));
  registerHooks({
    resolve(specifier, context, next) {
      if (blocked(specifier)) throw new Error(`${BLOCK_PREFIX} "${specifier}"`);
      const r = next(specifier, context);
      const pkg = packageOf(r.url);
      if (pkg && blocked(pkg)) throw new Error(`${BLOCK_PREFIX} "${specifier}" (resolves into ${pkg})`);
      return r;
    },
  });
}
