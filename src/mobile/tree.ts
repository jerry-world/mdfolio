import { dirname, isMarkdownPath, isPdfPath, resolvePath } from "../paths";

/** 폴더이면 children, 파일이면 uri 가 있다 */
export interface FolderNode {
  name: string;
  uri?: string;
  modified?: number;
  children?: FolderNode[];
}

export interface FoundFile {
  node: FolderNode;
  /** 연 폴더를 기준으로 한 위치(예: 여행/계획.md) */
  path: string;
}

export function isDocumentName(name: string): boolean {
  return isMarkdownPath(name) || isPdfPath(name);
}

/** 그림은 문서 안에서 찾을 때만 쓰므로 목록에서는 뺀다 */
export function visibleItems(nodes: FolderNode[]): FolderNode[] {
  return nodes
    .filter((node) => (node.children ? countDocuments(node.children) > 0 : isDocumentName(node.name)))
    .sort((left, right) => Number(!left.children) - Number(!right.children) || left.name.localeCompare(right.name, "ko", { numeric: true }));
}

export function countDocuments(nodes: FolderNode[]): number {
  return nodes.reduce((count, node) => count + (node.children ? countDocuments(node.children) : Number(isDocumentName(node.name))), 0);
}

export function filesIn(nodes: FolderNode[], prefix = ""): FoundFile[] {
  return nodes.flatMap((node) => (node.children ? filesIn(node.children, `${prefix}${node.name}/`) : [{ node, path: prefix + node.name }]));
}

/** 없어진 폴더이면 null */
export function folderAt(nodes: FolderNode[], names: string[]): FolderNode[] | null {
  let current = nodes;
  for (const name of names) {
    const next = current.find((node) => node.children && node.name === name);
    if (!next?.children) return null;
    current = next.children;
  }
  return current;
}

// 안드로이드는 한글 파일 이름을 만든 기기에 따라 풀어 쓴 자모로 주기도 한다
const normalized = (text: string) => text.normalize("NFC").toLowerCase();

export function findByPath(files: FoundFile[], path: string): FoundFile | undefined {
  const wanted = path.normalize("NFC");
  return files.find((file) => file.path.normalize("NFC") === wanted) ?? files.find((file) => normalized(file.path) === normalized(path));
}

/** 문서 안의 상대 경로를 연 폴더 기준 위치로 바꾼다 */
export function relativeTo(from: string, href: string): string {
  const base = from.includes("/") ? `/${dirname(from)}` : "";
  return resolvePath(base, href.startsWith("/") ? href.slice(1) : href).replace(/^\/+/, "");
}

/** [[이름]] 이 가리키는 파일 - 여러 개면 지금 문서와 가장 가까운 폴더의 것 */
export function findWikilink(files: FoundFile[], from: string, target: string): FoundFile | undefined {
  const wanted = normalized(target.replace(/^\/+/, ""));
  const matches = files.filter((file) => {
    const path = normalized(file.path);
    return [path, path.replace(/\.(md|markdown|mdown|mkd|mdx)$/, "")].some((candidate) => candidate === wanted || candidate.endsWith(`/${wanted}`));
  });
  const here = from.split("/").slice(0, -1);
  const shared = (path: string) => {
    const folders = path.split("/").slice(0, -1);
    let count = 0;
    while (count < here.length && folders[count] === here[count]) count += 1;
    return count;
  };
  return matches.sort((left, right) => shared(right.path) - shared(left.path) || left.path.length - right.path.length)[0];
}

export function searchByName(nodes: FolderNode[], query: string): FoundFile[] {
  const words = normalized(query).split(/\s+/).filter(Boolean);
  return filesIn(nodes)
    .filter((file) => isDocumentName(file.node.name) && words.every((word) => normalized(file.node.name).includes(word)))
    .sort((left, right) => left.node.name.localeCompare(right.node.name, "ko", { numeric: true }));
}
