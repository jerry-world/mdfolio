import { basicSetup } from "codemirror";
import { markdown } from "@codemirror/lang-markdown";
import { oneDark } from "@codemirror/theme-one-dark";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { openSearchPanel } from "@codemirror/search";

export interface MarkdownEditor {
  getText(): string;
  setText(text: string): void;
  setDark(dark: boolean): void;
  focus(): void;
  openSearch(): void;
  destroy(): void;
}

// 앱 화면과 어울리게 글꼴·여백만 맞춘다. 색은 라이트는 기본, 다크는 One Dark
const baseTheme = EditorView.theme({
  "&": { height: "100%", fontSize: "calc(14px * var(--doc-zoom, 1))" },
  ".cm-scroller": { fontFamily: '"SF Mono", Menlo, "D2Coding", Consolas, monospace', lineHeight: "1.6" },
  ".cm-content": { padding: "16px 0 80px" },
  "&.cm-focused": { outline: "none" },
});

export function createMarkdownEditor(parent: HTMLElement, text: string, dark: boolean, onChange: () => void): MarkdownEditor {
  const themeSlot = new Compartment();
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: text,
      extensions: [
        basicSetup,
        markdown(),
        EditorView.lineWrapping,
        baseTheme,
        themeSlot.of(dark ? oneDark : []),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) onChange();
        }),
      ],
    }),
  });
  return {
    getText: () => view.state.doc.toString(),
    // 바깥에서 파일이 바뀌어 내용을 갈아 끼울 때 - 되돌리기 기록에 남기지 않는 대신 커서는 가능한 자리에 둔다
    setText: (next) => {
      if (next === view.state.doc.toString()) return;
      const head = Math.min(view.state.selection.main.head, next.length);
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next }, selection: { anchor: head } });
    },
    setDark: (value) => view.dispatch({ effects: themeSlot.reconfigure(value ? oneDark : []) }),
    focus: () => view.focus(),
    openSearch: () => {
      view.focus();
      openSearchPanel(view);
    },
    destroy: () => view.destroy(),
  };
}
