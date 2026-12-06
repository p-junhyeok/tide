# Tide v0.2의 구조

Tide는 하나의 Node.js 프로세스가 브라우저 UI, HTTP API, MCP 엔드포인트, 예약 실행을 맡고, 데이터는 내장 DuckDB 파일에 저장하는 로컬 우선 데이터 플랫폼입니다.

## 구성 요소

```mermaid
flowchart TB
    UI[브라우저 UI] --> API[HTTP API /api]
    Agent[AI 에이전트] --> MCP[MCP /mcp]
    API --> Runner[실행기: 직렬 큐]
    Scheduler[15초 간격 예약 확인] --> Runner
    Runner --> WF[워크플로 엔진]
    WF --> Conn[원천 커넥터]
    WF --> WH[(DuckDB warehouse.duckdb)]
    Conn --> Ext[파일 · HTTP · Postgres · MySQL · SQLite · Python 크롤러]
    WF --> Graph[그래프 빌더]
    Graph --> WH
    MCP --> Tools[도구: 그래프 · SQL · 리니지]
    API --> Assistant[비서: 규칙 / LLM]
    Assistant --> Tools
    Tools --> WH
    API --> Store[state.json · secrets.json]
```

| 모듈 | 책임 |
| --- | --- |
| `core/warehouse.mjs` | DuckDB 연결, 적재, 모델 구체화, 테스트, 테이블 교체, 읽기 전용 SQL 검증 |
| `core/connectors.mjs` | 원천별 수집, HTTP 주소 검사, DB 연결 정보, 비밀 정보 가리기 |
| `core/crawler.mjs` | Python 크롤러 실행(임시 폴더, 환경 변수 정리, 시간 제한) |
| `core/workflow.mjs` | DAG 검증, `ref()`/`source()` 해석, 실행 순서, 재시도, 실패 격리 |
| `core/graph.mjs` | 그래프 설정 검증·생성, 자동 제안, 검색, 이웃, 리니지 |
| `core/tools.mjs` | MCP·LLM·규칙 모드가 함께 쓰는 도구 |
| `core/assistant.mjs` | 규칙 모드 답변과 LLM 호출, 출처 계산 |
| `core/llm.mjs` | Anthropic(공식 SDK), OpenAI 호환, Ollama 어댑터 |
| `core/scheduler.mjs` | 예약 설정, 다음 실행 시각, 도래한 예약 처리 |
| `core/state.mjs` | 초기 상태와 샘플 워크플로, 재시작 복구 |
| `server/app.mjs` | 앱 조립, 이전 버전 상태 보관, `/health`·`/mcp`·`/api` 분기 |
| `server/api.mjs` | REST API |
| `server/runner.mjs` | 비동기 실행 큐와 진행 상황 저장 |
| `server/mcp.mjs` | MCP JSON-RPC 처리와 Origin 검사 |
| `server/store.mjs` | 상태·비밀 정보 파일의 직렬화된 원자적 저장 |
| `bin/tide-mcp.mjs` | 표준 입출력 ↔ HTTP MCP 연결 |

런타임 의존성은 `@duckdb/node-api`와 `@anthropic-ai/sdk` 두 개입니다.

## 데이터 계층

| 스키마 | 만드는 작업 | 예 |
| --- | --- | --- |
| `raw` | 원천 노드 | `raw.product_prices` (+ `_tide_row`, `_tide_loaded_at`) |
| `staging` | `layer: staging` 모델 | `staging.stg_product_prices` |
| `mart` | `layer: mart` 모델 | `mart.product_latest` |
| `graph` | 그래프 노드 | `graph.nodes`, `graph.edges` |

테이블 이름은 워크스페이스 전체에서 하나의 작업만 만들 수 있습니다. 다른 워크플로가 만든 테이블과 모델은 `source()`/`ref()`로 참조할 수 있지만, 그 테이블은 해당 워크플로가 먼저 실행되어 있어야 합니다.

## 워크플로 실행

노드는 `source`, `model`, `graph` 세 종류이고 최대 50개입니다. 저장할 때 다음을 검사합니다.

- 순환 연결, 없는 대상, 중복 연결
- 테이블 이름 중복(워크플로 안팎)
- 모델 SQL의 `source()`/`ref()` 대상이 연결된 앞 단계에 있는지
- 모델 SQL이 `SELECT`/`WITH` 문 하나인지, 허용된 스키마만 쓰는지
- 그래프 설정의 엔티티·관계 형식

실행 요청은 `202`와 실행 ID를 바로 반환하고, 실행은 서버의 직렬 큐에서 하나씩 처리됩니다. 노드마다 상태(`pending → running → succeeded/failed/skipped`), 시도 횟수, 로그, 처리 건수, 테스트 결과를 저장하므로 UI는 `GET /api/runs/:id`로 진행 상황을 봅니다. `?wait=true`는 끝날 때까지 기다립니다. 같은 워크플로를 실행 중에 다시 요청하면 `409`입니다.

- **재시도**: 노드의 `retries`(0~3)만큼 2초 간격으로 다시 시도합니다. 데이터 테스트 실패는 재시도하지 않습니다.
- **실패 격리**: 실패한 노드의 하위 노드만 `skipped`가 되고, 독립 분기는 계속 실행합니다. `run.error`에 첫 실패 노드와 원인을 기록합니다.
- **취소**: `POST /api/runs/:id/cancel`은 대기 중인 실행을 바로 `cancelled`로 바꾸고, 실행 중이면 진행 중인 크롤러의 프로세스 그룹과 HTTP 페이지 수집을 멈춘 뒤 남은 노드를 `skipped`로 둡니다. 이미 시작한 SQL 모델 생성은 끝까지 진행합니다. 마지막 노드까지 끝난 뒤 도착한 취소는 결과를 바꾸지 않습니다.
- **원천 순서**: 원천 노드 사이의 연결은 데이터 전달 없이 실행 순서만 정합니다.
- **모델 테이블 교체**: 테이블 모델은 `<계층>.__tide_<이름>`에 먼저 만들고 테스트를 통과하면 한 트랜잭션에서 기존 테이블과 교체합니다. 테스트가 실패하면 기존 테이블을 유지합니다. 뷰 모델은 바로 만들고 테스트합니다.
- **크롤러 정리**: 크롤러 프로세스 그룹 ID를 `.data/crawler-pids/`에 기록하고, 서버가 비정상 종료된 뒤 다시 시작할 때 아직 남은 크롤러(`main.py`)를 종료합니다.
- **재시작 복구**: 서버가 실행 중에 중단되면 다음 시작 때 해당 실행을 `failed`로 표시합니다. 처리 중이던 노드는 `failed`, 대기 중이던 노드는 `skipped`가 됩니다.

실행 기록은 최근 1,000개를 보관하며, 실행 당시 워크플로 복사본(`workflowSnapshot`)을 포함합니다.

## 지식 그래프와 리니지

그래프 노드 설정은 엔티티(`name`, `label`, `model`, `key`, `title`, `properties`)와 관계(`type`, `label`, `model`, `from{entity,column}`, `to{entity,column}`)입니다. 실행하면 해당 워크플로가 만든 그래프 행을 지우고 다시 씁니다. 엔티티 ID는 `<엔티티>:<키 값>`이며, 양 끝 엔티티가 없는 관계는 제외하고 그 수를 로그에 남깁니다.

리니지는 저장된 데이터셋 메타데이터(`origin`, `upstream`)와 그래프 설정에서 계산합니다. 추측하지 않으므로, 실행한 적 없는 테이블은 리니지에 나타나지 않습니다.

자동 제안(`POST /api/graph/suggest`)은 테이블의 실제 값을 집계해 키·이름·범주·외래 키 후보를 고르고 이유를 함께 반환합니다. 결과는 저장하지 않으며, 사용자가 확정해 워크플로를 저장해야 반영됩니다.

## 예약 실행과 캘린더

v0.1의 예약 규칙을 유지합니다. 워크플로마다 여러 예약(매일·요일 선택, `Asia/Seoul`·`UTC`)을 둘 수 있고, 서버는 시작 직후와 15초마다 도래한 예약을 확인합니다. 다음 실행 시각을 먼저 저장한 뒤 실행하므로 그 사이 서버가 중단되면 해당 회차가 누락될 수 있습니다. 꺼져 있던 동안 지난 예약은 재시작 시 한 번으로 합쳐 실행합니다. 실행 캘린더는 최근 1,000개 실행으로 26주를 표시합니다.

## API

JSON 요청은 `Content-Type: application/json`을 사용하고, 오류는 `{ "error": "설명" }`입니다. 다른 출처(Origin)의 변경 요청은 `403`입니다.

| 메서드와 경로 | 결과 |
| --- | --- |
| `GET /api/state` | 워크플로, 실행, 데이터셋, 연결(`hasSecret`), 스케줄, 업로드, 크롤러, 설정, `capabilities` |
| `POST /api/workflows` | `{name}` 빈 워크플로, `{template: "commerce"}` 샘플 |
| `PUT /api/workflows/:id` | 검증 후 저장 |
| `DELETE /api/workflows/:id` | 삭제(스케줄이 있으면 거부). `?dropData=true`면 테이블·그래프 데이터도 삭제 |
| `POST /api/workflows/:id/run` | `202 {runId}`, `?wait=true`면 `{run, datasets}` |
| `POST /api/workflows/:id/preview` | `{nodeId, sql?, nodes?, edges?}` → 모델 SQL 50행 미리보기 |
| `GET /api/node-template/:type` | 새 노드 기본값 |
| `GET /api/runs/:id` | 실행 상세 |
| `POST /api/runs/:id/cancel` | 대기·실행 중인 실행 취소(`202`), 끝난 실행은 `409` |
| `POST /api/schedules`, `PUT/DELETE /api/schedules/:id` | 예약 관리 |
| `POST /api/schedules/:id/toggle` · `/run-now` | 일시정지·재개, 즉시 실행(`?wait=true`) |
| `GET /api/datasets/:id/preview` · `/csv` | 미리보기, CSV 다운로드 |
| `POST /api/query` | 읽기 전용 SQL |
| `POST /api/uploads?name=파일명` | 파일 본문 업로드(최대 50MB) |
| `DELETE /api/uploads/:id` | 사용 중이 아니면 삭제 |
| `POST /api/connections`, `PUT/DELETE /api/connections/:id` | 연결 관리(`secret`은 별도 저장) |
| `POST /api/connections/:id/test` | DB 테이블 목록 또는 HTTP 조회 확인 |
| `POST /api/crawlers`, `PUT/DELETE /api/crawlers/:id` | 크롤러 관리, 코드 변경 시 버전 증가 |
| `GET /api/crawlers/:id/versions/:n` | 이전 버전 코드 |
| `POST /api/crawlers/:id/test-run` | 적재 없이 실행 결과 20행과 로그 |
| `POST /api/graph/suggest` | 엔티티·관계 제안 |
| `GET /api/graph/stats` · `/search` · `/entities/:id` · `/subgraph` · `/lineage` | 그래프 조회 |
| `POST /api/chat` | `{question, history?}` → 출처 포함 답변 |
| `PUT /api/settings/llm` | LLM 제공자·모델·주소·키 |
| `GET /api/export` | 워크스페이스 JSON(비밀 정보 제외) |
| `POST /mcp` | MCP JSON-RPC ([MCP 문서](mcp.md)) |
| `GET /health` | 상태 확인 |

## 실행과 보관

Docker 이미지는 `node:24-bookworm-slim`에 `python3`, `requests`, `beautifulsoup4`를 설치하고, DuckDB의 `postgres`·`mysql`·`sqlite` 확장을 미리 내려받습니다. 컨테이너는 비루트 사용자로 실행하며 호스트의 `127.0.0.1`에만 포트를 엽니다. 상태와 데이터는 `/app/.data`(`tide-data` 볼륨)에 저장합니다.
