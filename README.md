# BiteVoyage Parking Navigator V1.0.0 Ultra Premium

## 실제 상태
코드 패키지이며 운영 배포본이 아닙니다. 전국 CSV 원본과 API 키 미확보 상태. 실제 데이터가 없으면 미연계/준비 중 표시. 가상 시설을 운영 데이터로 포함하지 않았습니다. 서울 실시간 및 Kakao 장소 어댑터는 공식 명세 기반 작성했으나 인증된 실제 호출은 미검증. 전국 TS는 확장 계약만 포함. 공휴일·특별요금·민영 전체 범위는 보장하지 않습니다.

## 설치 순서
1. GitHub에 `bitevoyage-parking` 저장소 생성(비공개 권장). 이 repository 폴더의 내용 전체를 업로드. `.github` 폴더도 포함. 인증키 업로드 금지.
2. https://www.data.go.kr/data/15012896/standard.do 에서 전국 CSV 전체 다운로드(지역별 검색 조건 없는 파일). `input/parking.csv`로 저장. Python 3에서 `python tools/build_data.py input/parking.csv` 실행. manifest count 및 지역 수를 확인. `public/data` 생성 파일 커밋. 공식 데이터는 월초 통합 제공되므로 매월 최신 CSV 교체. Workflow는 업로드한 CSV만 재빌드하며 신규 원본 자동 다운로드 기능은 아님. 검증 빌드는 artifact 다운로드 가능. 오래된 part 파일은 배포 전 현재 manifest에 없는 파일만 정리 가능(캐시 안정성 위해 이전 버전 보존 권장).
3. Cloudflare 계정 및 Workers 준비. `npm install`, `npx wrangler login`, `npx wrangler deploy`. 자동 배포는 기본 비활성; 원본 CSV 갱신 후 재배포 필요. Worker의 기본 workers.dev 주소 또는 Cloudflare에서 DNS/도메인 소유 확인 후 custom domain `parking.bitevoyage.com` 설정. Blogger 루트 도메인 DNS는 변경하지 말고 서브도메인만 구성. 도메인 지정은 권장안이며 실제 생성되지 않음.
4. 서울시 실시간 API 키: https://data.seoul.go.kr/dataList/OA-21709/A/1/datasetView.do. `npx wrangler secret put SEOUL_API_KEY`. 서울 API HTTPS 지원 및 응답 코드/필드/원본시각을 실제 키로 확인. HTTPS 상류가 실패하면 인증키를 평문 HTTP로 보내지 말고 공급기관 문의. 실시간 결과는 원본 갱신 10분 이내, 제공 상태 1 및 면수 유효, ID 또는 정확한 이름+주소 일치 시만 표시. `public/data/seoul-crosswalk.json`은 표준 ID:서울 공급자 ID 형태로 확인된 매핑만 추가. 정확한 매칭이 없는 시설은 미확인. 서울시 공식 안내상 실제 시점과 5분 이상 차이가 날 수 있음.
5. 카카오 개발자 앱 등록·REST 키 발급 후 `npx wrangler secret put KAKAO_REST_KEY`. 장소검색 쿼터·이용약관 확인. 장소 검색은 목적지 검색어만 전송. 직접 위치 검색은 브라우저 계산; 지도 표시/외부 이동 시 해당 공급자에게 좌표 전달 가능. 운영에서는 API 호출 제한/rate limiting 및 모니터링 설정 필요. CORS는 브라우저 접근 제한일 뿐 인증·남용 방지 수단 아님.
6. `/api/health`, `/data/manifest.json`, `/api/live/seoul` 및 `/api/places?q=수원화성` 확인. 결과/시각/실제 건수를 확인한 후 발행. API가 실제 작동하지 않으면 실시간 제공을 홍보하지 말 것.
7. Blogger 게시글의 HTML 모드에 `BiteVoyage_Parking_V100_Blogger_FULL.txt` 전체 붙여넣기. 기본 Worker 주소는 `https://parking.bitevoyage.com`. 실제 주소가 다르면 `python tools/generate_blogger.py https://실제-worker-주소` 실행해 본문 재생성. 로더는 본문 내 1회(테마가 이미 로더를 넣으면 그 줄 제거), 광고 6개. Blogger 편집기에서 HTML→작성모드 전환은 피하고 발행 후 코드 노출 확인. URL은 SEO PACK 기준으로 설정.
8. 실제 게시글 URL이 예상과 다르면 `public/site-config.mjs`의 BLOG_URL 및 `public/install.html`의 기본 링크 수정 후 Worker 재배포. PWA 런처는 Worker origin에 설치되며 standalone 실행 시 Blogger `#bv-parking-play`로 이동. 브라우저가 일반 탭을 열 수 있음. Blogger 자체 SW 설치는 아님. Android Chrome, iPhone Safari 실제 설치·앵커 랜딩 확인 필수. 네이버 인앱 브라우저는 외부 브라우저로 열기 안내.
9. 기존 5일장/랜덤여행 페이지에는 `docs/CROSS-LINKS.txt`의 링크를 삽입. 실제 Blogger 발행 주소 사용. 네이버 테라스 트립노트에도 신규 URL을 추가하여 양방향 완성.

## 개발자 테스트
`node --test tests/core.test.mjs`; `node --check public/app-v100.mjs`; `node --check src/worker.mjs`. 로컬 디자인 미리보기는 전체 패키지 상위 폴더에서 `python -m http.server 8080` 후 http://localhost:8080/Preview.html 접속. file://에서는 ES module이 차단될 수 있음. Preview에서 API는 연결되지 않습니다. 실제 Worker 주소에서 최종 테스트.

## 운영 주의
지도 타일 정책 준수, API별 쿼터 검토, 광고 테마 중복 및 CLS 점검, 개인정보 안내 추가. 자동화는 CSV 제공 후 검증 빌드만 수행. 별도 CDN·서버 운영비 및 Cloudflare 쿼터는 계정 조건 확인. 데이터·JS 변경 시 cache 버전 변경. 오류 시 직전 정상 배포로 rollback.
