# No AI Smell 🤖🚫

맛집 같은 걸 검색하면 AI가 찍어낸 듯한 블로그 글이 너무 많아요. 이 크롬 확장 프로그램은 **네이버·구글 검색 결과의 글을 Claude가 읽고, AI가 쓴 것 같은 글을 흐리게(또는 숨기거나 배지만) 표시**해줘요.

- ✍️ 사람 / 🤔 애매 / 🤖 AI 의심 배지 + 점수 (배지에 마우스를 올리면 판단 근거)
- 💰 광고·협찬(체험단, 원고료) 글 표시
- 결과 요약문뿐 아니라 **글 본문 앞부분까지 가져와서** 판별 (네이버 블로그는 모바일 페이지로 본문 추출)
- 같은 글은 7일간 캐시해서 다시 과금되지 않음
- 팝업에서 누적 토큰·비용(추정) 확인

## 설치

```bash
npm install
npm run build        # src/background.js → extension/background.js
```

1. 크롬에서 `chrome://extensions` 열기 → 오른쪽 위 **개발자 모드** 켜기
2. **압축해제된 확장 프로그램을 로드합니다** → 이 리포지토리의 `extension/` 폴더 선택
3. 열리는 설정 페이지에 **Claude API 키** 입력 → 저장
4. 네이버에서 `성수동 맛집` 검색해보기

## API 키와 비용

- [Claude Console](https://platform.claude.com/settings/keys)에서 API 키를 발급해요. **claude.ai 구독(Pro/Max)과는 별개**이고, 사용한 만큼 과금돼요. (Claude in Chrome은 구독으로 동작하지만, 직접 만든 확장 프로그램은 구독을 쓸 수 없어요.)
- 기본 모델은 **Claude Opus 5.5**예요. 설정에서 **Haiku 5.5**로 바꾸면 비용이 약 40분의 1로 줄어요.
- 대략적인 비용(검색 1번, 결과 약 10개, 본문 포함): Opus 5.5 ≈ 100~150원, Haiku 5.5 ≈ 3~5원
- 키는 `chrome.storage.local`에만 저장되고 `api.anthropic.com`으로만 전송돼요.

## 동작 방식

```
검색 결과 페이지 (content.js)
  └─ 결과 수집: 제목·요약·URL  (광고 링크는 판별하지 않고 💰 광고 표시만)
       └─ background.js
            ├─ 캐시 확인 (URL + 모델 기준, 7일)
            ├─ 본문 가져오기 (blog.naver.com → m.blog.naver.com, 2,500자까지)
            ├─ Claude Messages API: 6개씩 묶어서 판별, JSON 스키마로 구조화된 출력
            └─ 결과: ai_score(0~100), sponsored, reason
  └─ 기준 점수 이상이면 흐리게 / 숨기기 / 배지만
```

## 알아둘 점

- **AI 판별은 확률적이에요.** 사람이 쓴 글이 높은 점수를 받거나 그 반대일 수 있어요. 그래서 기본값은 숨기기가 아니라 흐리게 표시예요.
- 검색 결과의 제목·요약·본문 일부가 Anthropic API로 전송돼요.
- 본문을 가져오느라 모든 사이트 접근 권한(`https://*/*`)을 요청해요. 싫으면 설정에서 "본문까지 판별"을 끄세요. (권한은 그대로지만 요청은 하지 않아요.)
- 네이버·구글이 페이지 구조를 바꾸면 결과 수집 로직(`extension/content.js`의 `collectNaver`, `collectGoogle`)을 고쳐야 해요.

## 구조

| 파일 | 역할 |
|---|---|
| `extension/manifest.json` | MV3 매니페스트 |
| `extension/content.js`, `content.css` | 검색 결과 수집과 표시 |
| `src/background.js` | 본문 가져오기, Claude 호출, 캐시 (빌드되면 `extension/background.js`) |
| `extension/options.*`, `popup.*` | 설정 페이지, 팝업 |
| `extension/settings.js` | 공통 설정과 모델 목록 |

## License

MIT
