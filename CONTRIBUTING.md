# Tide에 기여하기

Node.js 24 이상과 Python 3, 또는 Docker Compose로 실행하세요. 로컬에서는 `npm install` 후 실행합니다. 실행 방법은 [README](README.md)에 있습니다.

## 변경하고 확인하기

1. 해결할 문제와 관찰 가능한 결과를 설명하세요.
2. 관련 코드를 수정하세요.
3. 실행 동작을 바꿨다면 `test/`의 관련 테스트 파일에 해당 행동을 검증하는 테스트를 추가하세요.
4. 검증 명령을 실행하세요.

```bash
npm test
npm run check
```

UI를 바꿨다면 브라우저에서 변경한 화면과 좁은 화면을 확인하세요. 샘플 실행, 데이터셋 미리보기와 데이터 조회가 필요한 변경이면 함께 검증하세요.

Docker 실행에 영향을 주는 변경은 다음 구성으로 확인하세요.

```bash
docker compose up --build -d
docker compose ps
```

## 코드의 책임

모듈별 책임은 [구조 문서](docs/architecture.md#구성-요소)에 정리했습니다. 주요 원칙은 다음과 같습니다.

- `core/`는 HTTP와 화면 상태를 모릅니다. 상태 파일 경로나 요청 객체를 넣지 마세요.
- 외부 시스템 검증(URL, DB 연결, 업로드)은 그 시스템과 만나는 경계에 둡니다.
- MCP, LLM, 규칙 모드는 `core/tools.mjs`의 같은 도구를 사용합니다. 새 조회 기능은 도구로 추가하세요.
- 비밀 정보는 `server/store.mjs`의 비밀 저장소에만 둡니다.
- `public/`은 빌드 없는 브라우저 UI입니다.

PostgreSQL·MySQL 원천을 바꿨다면 컨테이너로 실제 연결을 확인하세요.

```bash
docker run -d --rm --name pg -e POSTGRES_PASSWORD=pw -p 127.0.0.1:55432:5432 postgres:16-alpine
docker run -d --rm --name my -e MYSQL_ROOT_PASSWORD=pw -p 127.0.0.1:53306:3306 mysql:8.4
```

## 변경 제안에 포함할 내용

- 해결한 문제와 달라지는 동작
- 실행한 검증과 결과
- 데이터 형식이나 저장 상태에 미치는 영향
- 새 기능의 제한과 후속 작업

자격증명, `.env`, `.data`, 실제 개인 데이터와 생성한 브라우저 산출물은 제출하지 마세요. 샘플은 재배포 가능한 직접 작성한 데이터를 사용하세요. 외부 의존성을 추가하기 전에는 필요한 이유와 기존 기능으로 해결할 수 없는 점을 설명하세요.
