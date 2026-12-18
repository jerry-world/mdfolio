const MAX_HITS = 5000;
const SKIPPED_TAGS = new Set(["SCRIPT", "STYLE", "SVG", "TEXTAREA"]);

export interface FindResult {
  count: number;
  current: number;
}

export class Finder {
  private hits: HTMLElement[] = [];
  private current = -1;
  private root: HTMLElement | null = null;

  clear(): void {
    const parents = new Set<Node>();
    for (const hit of this.hits) {
      const parent = hit.parentNode;
      if (!parent) continue;
      parent.replaceChild(document.createTextNode(hit.textContent ?? ""), hit);
      parents.add(parent);
    }
    parents.forEach((parent) => parent.normalize());
    this.hits = [];
    this.current = -1;
    this.root = null;
  }

  search(root: HTMLElement, query: string): FindResult {
    this.clear();
    if (!query) return { count: 0, current: 0 };
    this.root = root;
    const needle = query.toLowerCase();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        let element = node.parentElement;
        while (element && element !== root) {
          if (SKIPPED_TAGS.has(element.tagName.toUpperCase()) || element.classList.contains("mermaid-block")) {
            return NodeFilter.FILTER_REJECT;
          }
          element = element.parentElement;
        }
        return node.nodeValue && node.nodeValue.toLowerCase().includes(needle) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      },
    });
    const textNodes: Text[] = [];
    while (walker.nextNode()) textNodes.push(walker.currentNode as Text);

    for (const textNode of textNodes) {
      let node: Text = textNode;
      let index = node.nodeValue!.toLowerCase().indexOf(needle);
      while (index >= 0 && this.hits.length < MAX_HITS) {
        const match = node.splitText(index);
        const rest = match.splitText(query.length);
        const mark = document.createElement("mark");
        mark.className = "find-hit";
        match.parentNode!.replaceChild(mark, match);
        mark.append(match);
        this.hits.push(mark);
        node = rest;
        index = node.nodeValue!.toLowerCase().indexOf(needle);
      }
    }
    if (this.hits.length) this.move(0, true);
    return this.result();
  }

  move(delta: number, absolute = false): FindResult {
    if (!this.hits.length) return this.result();
    this.hits[this.current]?.classList.remove("current");
    const length = this.hits.length;
    this.current = absolute ? delta : (((this.current + delta) % length) + length) % length;
    const hit = this.hits[this.current];
    hit.classList.add("current");
    hit.scrollIntoView({ block: "center" });
    return this.result();
  }

  isActiveOn(root: HTMLElement): boolean {
    return this.root === root;
  }

  private result(): FindResult {
    return { count: this.hits.length, current: this.hits.length ? this.current + 1 : 0 };
  }
}
