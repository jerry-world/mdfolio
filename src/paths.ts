const WINDOWS_DRIVE = /^[a-zA-Z]:[\\/]/;

export function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || path.startsWith("\\\\") || WINDOWS_DRIVE.test(path);
}

function separatorOf(path: string): string {
  return WINDOWS_DRIVE.test(path) || path.startsWith("\\\\") ? "\\" : "/";
}

export function dirname(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index > 0 ? path.slice(0, index) : path;
}

export function basename(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return path.slice(index + 1);
}

export function resolvePath(baseDirectory: string, relative: string): string {
  const target = isAbsolutePath(relative) ? relative : `${baseDirectory}/${relative}`;
  const separator = separatorOf(target);
  const segments = target.split(/[\\/]+/);
  const resolved: string[] = [];
  for (const segment of segments) {
    if (segment === ".") continue;
    if (segment === "..") {
      if (resolved.length > 1) resolved.pop();
      continue;
    }
    resolved.push(segment);
  }
  const joined = resolved.join(separator);
  return target.startsWith("/") && !joined.startsWith("/") ? `/${joined}` : joined;
}

export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown|mdown|mkd|mdx)$/i.test(path);
}

export function isPdfPath(path: string): boolean {
  return /\.pdf$/i.test(path);
}

export function isExternalUrl(href: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(href) && !/^file:/i.test(href) && !WINDOWS_DRIVE.test(href);
}
