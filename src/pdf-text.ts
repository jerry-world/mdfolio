/** PDF 글자 조각 하나(엔진이 주는 단위). hasEOL 이면 뒤에서 줄이 바뀐다 */
export interface TextPiece {
  str: string;
  hasEOL: boolean;
}

/** 쪽 하나의 글자를 이어 붙인 것. starts·ends 는 text 의 글자마다 원래 조각과 그 안의 위치를 가리킨다 */
export interface PageText {
  text: string;
  pieces: number[];
  starts: number[];
  ends: number[];
}

export interface TextSpan {
  piece: number;
  start: number;
  end: number;
}

// 맥에서 만든 PDF 는 한글이 자모로 풀려 있기도 하다. 첫소리에 가운뎃소리·끝소리와 결합 기호를 묶어 한 글자로 합친다
const CLUSTER = /[\s\S][\u1160-\u11ff\u0300-\u036f\u3099\u309a]*/gu;

// 공백 자리에 제어 문자를 넣는 PDF(크롬이 한글 글꼴로 만든 것 등)가 있다. 길이는 그대로 둔다
export function cleanText(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
}

export function joinPageText(source: TextPiece[]): PageText {
  const page: PageText = { text: "", pieces: [], starts: [], ends: [] };
  const push = (characters: string, piece: number, start: number, end: number) => {
    page.text += characters;
    for (let index = 0; index < characters.length; index += 1) {
      page.pieces.push(piece);
      page.starts.push(start);
      page.ends.push(end);
    }
  };
  source.forEach((piece, index) => {
    for (const cluster of piece.str.matchAll(CLUSTER)) {
      push(cluster[0].normalize("NFC"), index, cluster.index, cluster.index + cluster[0].length);
    }
    if (piece.hasEOL) push("\n", index, piece.str.length, piece.str.length);
  });
  return page;
}

// 줄이 바뀌며 끊긴 낱말도 찾고, 검색어의 공백은 PDF 에 공백이 빠져 있어도 맞는 것으로 본다
export function findPattern(query: string): RegExp | null {
  const words = query.normalize("NFC").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const escape = (character: string) => character.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
  return new RegExp(words.map((word) => Array.from(word).map(escape).join("\\n?")).join("\\s*"), "giu");
}

export function findInPage(page: PageText, pattern: RegExp): TextSpan[][] {
  return Array.from(page.text.matchAll(pattern), (match) => {
    const spans: TextSpan[] = [];
    for (let index = match.index; index < match.index + match[0].length; index += 1) {
      if (page.starts[index] === page.ends[index]) continue;
      const last = spans[spans.length - 1];
      if (last?.piece === page.pieces[index]) last.end = page.ends[index];
      else spans.push({ piece: page.pieces[index], start: page.starts[index], end: page.ends[index] });
    }
    return spans;
  });
}
