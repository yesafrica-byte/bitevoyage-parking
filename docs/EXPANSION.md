# 공급자 확장
공식 기본정보는 표준 CSV ID를 canonical ID로 사용합니다. 신규 실시간 공급자는 `src/providers.mjs`에 별도 정규화 모듈을 추가해 provider/providerId/name/address/capacity/available/observedAt을 반환하십시오. ID 교차표는 공식 시설정보 또는 관리기관 확인을 근거로 작성합니다. 이름만으로 매칭하지 않습니다. 원본 시각이 없는 응답은 실시간 여유·만차를 표시하지 않습니다.

한국교통안전공단 API(15099883): 공식 명세의 요청 필드 serviceKey, pageNo, numOfRows, format=2, sidoCd, sigunguCd 및 PrkRealtimeInfo 응답 그룹까지 확인. 정확한 operation URL 및 내부 필드/시각, 표준데이터 ID 대응은 인증키와 활용가이드로 확인 필요. 현재 활성 어댑터는 서울 GetParkingInfo뿐이며 전국 TS 연계는 구현·검증되지 않았습니다. 지자체별 어댑터도 동일 계약으로 확장합니다.

시설정보(전기차 충전, 대형차, 할인, 야간 무료, 일일 상한), 공휴일 달력, 다국어, 최근 검색·시설유형 추가 필터는 후속 모듈 대상입니다. 확인되지 않은 속성을 추정하지 않습니다. 지도는 Leaflet + OSM 기본 타일 선택형: https://operations.osmfoundation.org/policies/tiles/ 준수, 대량 트래픽에서는 상용 허가 타일/지도 제공사 전환. 자동 타일 다운로드 및 오프라인 지도 없음.
