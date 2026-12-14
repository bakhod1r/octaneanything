// Minimal glob for --only: ** any depth, * within a segment, ? one char. Matches a
// repo-relative path, or any suffix of it when the glob has no slash.
export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i++;
        if (glob[i + 1] === '/') i++;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(glob.includes('/') ? `^${re}$` : `(^|/)${re}$`);
}

export function matchesGlob(glob: string, rel: string): boolean {
  return globToRegExp(glob).test(rel.split('\\').join('/'));
}

/** The longest literal run of the glob: a safe substring filter for the runners. */
export function literalHint(glob: string): string {
  return glob.split(/[*?]+/).sort((a, b) => b.length - a.length)[0] ?? '';
}
