---
title: MD Viewer 기능 둘러보기
tags: [markdown, viewer]
related:
  - "[[linked-note]]"
date: 2026-12-17
---

# MD Viewer 기능 둘러보기

이 문서는 뷰어가 지원하는 표기를 한 번에 확인하는 예시입니다. [아래 표](#표)로 바로 가기.

## 표

| 기능 | 단축키 | 비고 |
|---|---|---|
| 파일 열기 | `⌘O` | 여러 개 선택 가능 |
| 분할 | `⌘\` | 최대 4개 |
| 찾기 | `⌘F` | `Enter` 다음, `⇧Enter` 이전 |

## 코드

```rust
fn main() {
    println!("안녕, MD Viewer");
}
```

```ts
const greet = (name: string) => `hello ${name}`;
```

## Mermaid

```mermaid
flowchart LR
  A[Finder 더블클릭] --> B(Rust: 파일 받기)
  B --> C{화면 준비?}
  C -- 예 --> D[탭으로 열기]
  C -- 아니오 --> E[대기열에 보관]
```

## 안내 상자

> [!note] 참고
> Obsidian 형식의 안내 상자입니다.

> [!warning] 주의
> 경고 상자는 주황색입니다.

> [!tip]- 접힌 상자 (제목을 누르면 펼쳐짐)
> 숨겨져 있던 내용입니다.

## 링크와 이미지

- 위키링크: [[linked-note]] / 별칭: [[linked-note|연결된 문서(별칭)]] / 제목으로: [[linked-note#두 번째 절]]
- 상대 경로 링크: [sub/nested.md](sub/nested.md)
- 외부 링크: <https://github.com>
- 없는 위키링크: [[없는-문서]]

![로고](sub/images/logo.png)

## 체크박스와 각주

- [x] 탭으로 여러 문서 보기
- [x] 화면 분할
- [ ] Windows·Linux 판

각주 예시입니다.[^1]

[^1]: 각주 내용은 문서 맨 아래에 나옵니다.

<img src="x" onerror="document.title='XSS'"> ← 이 줄의 스크립트는 실행되지 않아야 합니다(정화 확인용).
