# 챌섭 S5 로드 투 그마 & 챌린저 트래커 (`loadtochall`)

메이플스토리 챌린저스 월드 시즌 5 (v.1.2.422 기준) 전용 숙제·경험치·보스 결정석·제네시스 해방·장비 로드맵·명장작 통합 대시보드입니다.
Cloudflare Workers + Static Assets 구조로, 방문자가 API 키 없이 **캐릭터 닉네임만 검색**하여 최신 정보를 불러올 수 있습니다.

## 폴더 구조
- `wrangler.jsonc` : Cloudflare Workers & 정적 파일(`/public`) 설정
- `src/worker.js` : 넥슨 Open API 프록시 서버 (`/api/character`, `/api/health`)
- `public/index.html` : 웹 대시보드 본체

## Cloudflare 배포 & API 키 등록 요약
1. 이 폴더의 파일(`wrangler.jsonc`, `src/`, `public/`)을 GitHub 저장소에 업로드합니다.
2. Cloudflare 대시보드 → `Workers 및 Pages` → `loadtochall` → `설정` → `빌드(Git)`에서 GitHub 저장소를 연결합니다.
3. `설정` → `변수 및 시크릿`에서 변수명 `NEXON_API_KEY`, 유형 `비밀(Secret)`으로 넥슨 Open API 키를 저장합니다.
4. 이후 3주차·4주차 업데이트 시 GitHub의 `public/index.html`만 교체하면 자동 배포됩니다!

> Data based on NEXON Open API
