const STORAGE_KEY = "mdfolio.recentFiles";
export const MAX_RECENT_FILES = 30;

export function withRecent(list: string[], path: string): string[] {
  return [path, ...list.filter((candidate) => candidate !== path)].slice(0, MAX_RECENT_FILES);
}

export function parseRecent(raw: string | null): string[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, MAX_RECENT_FILES) : [];
  } catch {
    return [];
  }
}

export function recentFiles(): string[] {
  return parseRecent(localStorage.getItem(STORAGE_KEY));
}

export function rememberFile(path: string): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(withRecent(recentFiles(), path)));
}
