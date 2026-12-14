// The one write helper for files octane-anything writes inside a project (unit files, reports, audit log, enabled.json,
// the port stub). A write is refused when the directory it goes to resolves outside the project root (octane-port or a
// unit directory that is a symlink to elsewhere), and when the file already exists as a symlink (it would be written through).
import fs from 'node:fs';
import path from 'node:path';
import { UsageError } from './unit.js';

const within = (real: string, root: string) => real === root || real.startsWith(root + path.sep);

function nearestExistingReal(p: string): string {
  let probe = path.resolve(p);
  for (;;) {
    try {
      return fs.realpathSync(probe);
    } catch {
      let link = false;
      try {
        link = fs.lstatSync(probe).isSymbolicLink();
      } catch {
        /* not there */
      }
      if (link) throw new UsageError(`refusing to write: ${probe} is a dangling symlink`);
      const up = path.dirname(probe);
      if (up === probe) return probe;
      probe = up;
    }
  }
}

/** Throws a UsageError unless writing `file` (or creating `dir`) stays inside the realpath of `root`. */
export function assertWritable(root: string, target: string, isDir = false): void {
  const realRoot = fs.realpathSync(root);
  const dir = isDir ? target : path.dirname(target);
  const real = nearestExistingReal(dir);
  if (!within(real, realRoot)) {
    throw new UsageError(`refusing to write ${target}: its directory resolves to ${real}, outside the project root ${realRoot} (a symlinked octane-port or unit directory?)`);
  }
  if (!isDir) {
    let st: fs.Stats | null = null;
    try {
      st = fs.lstatSync(target);
    } catch {
      /* new file */
    }
    if (st?.isSymbolicLink()) throw new UsageError(`refusing to write ${target}: it is a symlink (to ${safeLink(target)}); octane-anything never writes through a symlinked file. Remove the link first.`);
    if (st?.isDirectory()) throw new UsageError(`refusing to write ${target}: it is a directory`);
  }
}

function safeLink(f: string): string {
  try {
    return fs.readlinkSync(f);
  } catch {
    return '?';
  }
}

export function safeMkdir(root: string, dir: string): void {
  assertWritable(root, dir, true);
  fs.mkdirSync(dir, { recursive: true });
  assertWritable(root, dir, true);
}

export function safeWrite(root: string, file: string, data: string | Uint8Array, opts: { append?: boolean } = {}): void {
  assertWritable(root, file);
  safeMkdir(root, path.dirname(file));
  assertWritable(root, file);
  if (opts.append) fs.appendFileSync(file, data);
  else fs.writeFileSync(file, data);
}
