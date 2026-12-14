// Who called? Console calls and timers made by the unit's own source files belong to the
// component; those made by a framework in node_modules or by the runner do not.
import fs from 'node:fs';

/**
 * Returns `isFrameworkFrame(stack)`: true unless the first caller frame (skipping the runner's own
 * frames and Zone) is one of `userFiles`. `runnerFrames` are path fragments of the runner's own files.
 */
export function createFrameChecker(userFiles: string[], runnerFrames: string[]): (stack: string) => boolean {
  const realCache = new Map<string, string>();
  const real = (p: string): string => {
    let r = realCache.get(p);
    if (r === undefined) {
      try {
        r = fs.realpathSync(p);
      } catch {
        r = p;
      }
      realCache.set(p, r);
    }
    return r;
  };
  const own = new Set(userFiles.map((f) => real(f)));
  return (stack: string): boolean => {
    const lines = stack.split('\n').slice(1);
    const caller = lines.find((l) => !runnerFrames.some((f) => l.includes(f)) && !/[\\/]zone(\.js)?[\\/]|zone\.js|zone-node/.test(l));
    if (!caller) return true;
    const m = /\(?((?:file:\/\/)?\/[^()]*?):\d+:\d+\)?\s*$/.exec(caller);
    if (!m) return true;
    let file = m[1]!;
    if (file.startsWith('file://')) {
      try {
        file = decodeURIComponent(new URL(file).pathname);
      } catch {
        return true;
      }
    }
    return !own.has(real(file));
  };
}

/** Packages that are the UI framework runtime (or its scheduler) or the test DOM (jsdom: its requestAnimationFrame uses its own timers): their timers always stay real. */
const FRAMEWORK_PACKAGES = /^(react|react-dom|react-is|scheduler|octane|@octane\/.*|octane-.*|vue|@vue\/.*|svelte|solid-js|@solidjs\/.*|@angular\/.*|zone\.js|preact|rxjs|jsdom)$/;

/** Package name of a file inside node_modules (last node_modules segment), or undefined. */
export function packageOf(file: string): string | undefined {
  const i = file.replace(/\\/g, '/').lastIndexOf('/node_modules/');
  if (i < 0) return undefined;
  const parts = file.replace(/\\/g, '/').slice(i + '/node_modules/'.length).split('/');
  if (parts[0]?.startsWith('@')) return parts.length > 1 ? `${parts[0]}/${parts[1]}` : undefined;
  return parts[0];
}

/**
 * Returns `isTimerCaller(stack)`: true when the first caller frame is the unit's own code or a
 * library in node_modules that is not the UI framework runtime (Radix, floating-ui, ...). False for
 * react/react-dom/scheduler/octane/vue/svelte/solid-js/@angular/zone.js/preact, the adapter and
 * runner (they live in node_modules/.cache), Node internals and anything unrecognised.
 */
export function createTimerCallerChecker(userFiles: string[], runnerFrames: string[]): (stack: string) => boolean {
  const isUserFrameworkFree = createFrameChecker(userFiles, runnerFrames);
  return (stack: string): boolean => {
    if (!isUserFrameworkFree(stack)) return true;
    const lines = stack.split('\n').slice(1);
    const caller = lines.find((l) => !runnerFrames.some((f) => l.includes(f)) && !/[\\/]zone(\.js)?[\\/]|zone\.js|zone-node/.test(l));
    if (!caller) return false;
    const m = /\(?((?:file:\/\/)?\/[^()]*?):\d+:\d+\)?\s*$/.exec(caller);
    if (!m) return false;
    let file = m[1]!;
    if (file.startsWith('file://')) {
      try { file = decodeURIComponent(new URL(file).pathname); } catch { return false; }
    }
    const pkg = packageOf(file);
    if (!pkg || pkg.startsWith('.')) return false; // not in node_modules, or the adapter cache (.cache)
    return !FRAMEWORK_PACKAGES.test(pkg);
  };
}
