EXCEL HUD v3.0.0 - 배포 및 교체 안내

[파일 교체]
1. 저장소 최상위 server.js 교체
2. public 폴더의 기존 파일은 유지하고, 아래 신규 파일을 추가
   - public/support.html
   - public/site-admin.html
3. public/index.html 교체 (관리자 메뉴에 사이트 관리/후원 사이트 링크 추가)
4. package.json 교체 (버전 3.0.0)

[Render 환경변수 - 필수]
- HUD_KEY: 기존 HUD 관리자/리모컨 API와 WebSocket 보호용 키 (필수, 기존 값이 없다면 새로 설정)
- SITE_ADMIN_PASSWORD: 사이트 관리 패널 관리자 로그인 비밀번호
- SITE_AUTH_SECRET: 로그인 토큰 서명 키. 32자 이상의 임의 문자열 사용
- 기존 HUD_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY는 기존 설정 그대로 유지

주의: HUD_KEY, SITE_ADMIN_PASSWORD, SITE_AUTH_SECRET은 각각 서로 다른 값으로 설정하고 절대 브라우저나 공개 저장소에 올리지 마세요. HUD_KEY가 비어 있으면 기존 관리자 API와 WebSocket 접속이 차단됩니다.
SITE_AUTH_SECRET을 바꾸면 기존 후원 사이트 로그인 세션이 모두 만료됩니다.

[주소]
- 기존 관리자: /
- 사이트 관리 패널: /site-admin.html
- 시청자 후원 사이트: /support.html
- 기존 리모컨: /remote.html

[시청자 이용]
- 아이디는 영문/숫자/_ 조합 4~20자
- 비밀번호 8자 이상
- 2차 인증번호는 숫자 4자리
- 가입 직후 잔액은 0P
- 사이트 관리 패널에서 잔액을 충전/차감
- 로그인할 때마다 아이디, 비밀번호, 4자리 인증번호를 입력
- 시그와 후원 대상을 선택하고 보유 포인트로 전송
- 잔액 차감 후 기존 HUD의 현재 시그/대기열/알림 화면으로 전송
- 시그헌터 자동 품절 모드가 켜져 있으면 같은 시그 칸을 자동 품절 처리

[사이트 관리]
- 계정 검색/목록, 아이디/닉네임 변경, 비밀번호/2차 인증번호 재설정
- 잔액 추가/차감, 계정 정지/해제, 계정 삭제
- 후원 사이트 이름/설명/강조 색상 변경

[데이터 저장]
회원 계정과 해시된 비밀번호/인증번호는 기존 hud_state.data JSONB 안에 저장됩니다.
별도 SQL 테이블은 추가하지 않습니다. Supabase의 hud_state 테이블에 service_role의 SELECT/INSERT/UPDATE 권한이 있어야 합니다.
운영 중에는 Supabase 연결을 권장합니다. Supabase 없이 Render 로컬 파일에만 저장하면 재배포/인스턴스 교체 시 계정 데이터가 사라질 수 있습니다.

[보안 메모]
- 비밀번호와 4자리 인증번호는 scrypt 해시로 저장하며 원문을 저장하지 않습니다.
- 관리자 계정은 SITE_ADMIN_PASSWORD로 별도 보호합니다.
- 로그인 토큰은 SITE_AUTH_SECRET으로 서명하고 7일 후 만료됩니다.
- 4자리 인증번호는 사용자가 가입 시 직접 정하는 로그인용 추가 비밀번호입니다. SMS/앱 OTP처럼 별도 기기로 전달되는 인증은 아닙니다.
- 잔액은 사이트 내부 가상 포인트이며 실제 결제/현금 충전 기능은 포함하지 않습니다.
- 실제 배포 전 Render에서 환경변수를 설정하고, 테스트 계정으로 가입/로그인/잔액 차감/대기열 진입을 검증하세요.

이번 버전은 기존 HUD와 새 후원 사이트를 연결한 코드 업데이트입니다. 실제 Render 배포 및 Supabase 운영 환경에서의 최종 테스트는 배포 후 진행해야 합니다.
