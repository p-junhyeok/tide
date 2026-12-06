<img src="docs/logo.svg" width="160" alt="Tide">

# Tide

[![Verify Tide](https://github.com/p-junhyeok/tide/actions/workflows/ci.yml/badge.svg)](https://github.com/p-junhyeok/tide/actions/workflows/ci.yml)

**데이터 원천을 클릭으로 연결하고, SQL로 정리하고, 그 결과를 챗봇이 쓰는 지식 그래프로 만드는 로컬 데이터 플랫폼입니다.**

n8n처럼 노드를 이어 원천(파일·API·데이터베이스·크롤러)을 연결하고, Airflow처럼 순서와 일정을 관리하고, dbt처럼 SQL 모델과 테스트로 데이터를 가공합니다. 마지막으로 마트 테이블을 엔티티와 관계로 바꿔 **지식 그래프**를 만들고, Claude 같은 AI가 [MCP](docs/mcp.md)로 그래프·SQL·리니지를 조회해 **출처가 붙은 답**을 하도록 합니다.

```mermaid
flowchart LR
    A[파일 · API · DB · 크롤러] --> B[raw]
    B --> C[staging SQL 모델]
    C --> D[mart SQL 모델 + 테스트]
    D --> E[지식 그래프]
    E --> F[MCP · AI 스튜디오]
```

모든 데이터는 내 컴퓨터의 DuckDB 파일에 저장됩니다. 샘플 실행과 규칙 기반 챗봇에는 클라우드 계정이나 API 키가 필요하지 않습니다.

## 5분 시작하기

Docker Desktop이 필요합니다.

```bash
git clone https://github.com/p-junhyeok/tide.git
cd tide
docker compose up --build -d
```

[http://localhost:4318](http://localhost:4318)을 여세요.

1. **워크플로**에서 준비된 `커머스 데이터에서 지식 그래프까지`를 열고 **실행**을 누르세요. 노드 8개가 차례로 실행되며 처리 건수와 로그가 표시됩니다.
2. **지식 그래프**에서 `김민수`를 검색하세요. 고객 → 주문 → 상품 관계를 따라갈 수 있습니다.
3. **AI 스튜디오**에서 질문하세요.
   - `평균 가격은 얼마야?` → 42,083원 (`mart.product_latest` 기준)
   - `김민수가 주문한 상품은?` → 그래프 2단계를 따라간 상품 3개
   - `상품 데이터는 어디서 왔어?` → 원천부터 마트까지의 경로

샘플은 상품 가격 99건, 고객 8명, 주문 30건입니다. 가격 정제 단계에서 잘못된 레코드 1건과 중복 2건을 빼 96건을 남기고, 마트에는 상품별 최신 가격 12건이 저장됩니다. 지식 그래프에는 엔티티 59개(상품·카테고리·고객·도시·주문)와 관계 80개가 생깁니다.

포트를 바꾸려면 `TIDE_PORT=4320 docker compose up --build -d`를 실행하세요.

## 내 데이터 연결하기

**워크플로**에서 **새 워크플로**를 만들고 **원천** 노드를 추가하세요. 원천 노드는 데이터를 읽어 `raw.<테이블 이름>`에 적재합니다.

| 원천 | 설정 | 비고 |
| --- | --- | --- |
| 파일 | CSV, JSON, JSONL, Parquet 업로드 | 최대 50MB. 예제: [customers.csv](examples/customers.csv), [products.json](examples/products.json) |
| HTTP API | 주소, 응답 안의 레코드 경로(예: `data.items`), 페이지 번호 방식 반복 | Bearer 토큰이나 사용자 지정 헤더는 **원천 관리 → 연결**에 저장 |
| PostgreSQL · MySQL | 연결 + 테이블 이름 또는 SQL 질의 | 읽기 전용으로 연결합니다 |
| SQLite | `.db`/`.sqlite` 파일 업로드 + 테이블 이름 | |
| 크롤러 | 등록한 Python 코드 + 파라미터 | 아래 참고 |
| 샘플 | 내장 상품·고객·주문 | 연습용 |

적재 방식은 **교체**(매번 새로 씀)와 **추가**(기존 행 뒤에 붙임)가 있습니다. 모든 raw 테이블에는 적재 순서 `_tide_row`와 적재 시각 `_tide_loaded_at` 컬럼이 붙습니다.

컨테이너 안에서 내 컴퓨터의 데이터베이스에 접속하려면 호스트를 `host.docker.internal`로 입력하세요. 사내 HTTP API(사설 IP·`http://`)는 기본적으로 막혀 있습니다. 필요하면 `TIDE_ALLOW_PRIVATE_NETWORK=1 docker compose up -d`로 허용하세요.

### 크롤러 코드 관리하기

**원천 관리 → 크롤러**에서 Python 코드를 등록하고 편집합니다. 저장할 때마다 버전이 올라가고 최근 20개 버전을 보관합니다. **테스트 실행**은 데이터를 적재하지 않고 결과 일부와 로그만 보여줍니다.

크롤러 규칙은 다음과 같습니다.

- 노드에 입력한 파라미터는 `TIDE_PARAMS` 환경 변수(JSON)로 전달됩니다.
- 결과는 표준 출력에 JSON 배열 또는 JSON Lines로 쓰거나, `TIDE_OUTPUT_DIR` 폴더에 `output.csv`·`output.json`·`output.jsonl`·`output.parquet` 중 하나를 씁니다.
- 진행 로그는 표준 오류(`print(..., file=sys.stderr)`)로 남기면 실행 기록에 표시됩니다.
- 기본 시간 제한은 300초(최대 3600초)입니다. 환경 변수는 정리해서 전달하지만, 크롤러는 Tide와 같은 권한으로 실행되므로 `.data` 폴더의 파일을 읽을 수 있습니다([보안](SECURITY.md#크롤러-코드-실행)).

Docker 이미지에는 `python3`, `requests`, `beautifulsoup4`가 들어 있습니다. 크롤러별 패키지 설치는 아직 지원하지 않습니다. 예제는 `경쟁사 가격 크롤러 (예제)`를 참고하세요.

> 크롤러는 **내가 작성했거나 검토한 코드**를 실행하는 기능입니다. 출처를 모르는 코드는 등록하지 마세요.

## SQL 모델로 가공하기 (dbt 방식)

**SQL 모델** 노드는 `SELECT` 문 하나로 `staging.<이름>` 또는 `mart.<이름>` 테이블(또는 뷰)을 만듭니다.

```sql
select customer_id, name, city
from {{ source('customers') }}        -- raw.customers
where tier <> '탈퇴'
```

- `{{ source('테이블') }}`은 원천이 적재한 `raw.테이블`, `{{ ref('모델') }}`은 다른 모델이 만든 테이블입니다. 같은 워크플로의 작업을 참조하면 그 작업을 앞에 연결해야 저장됩니다. 다른 워크플로가 만든 테이블은 연결 없이 참조할 수 있지만 그 워크플로를 먼저 실행해 두어야 합니다.
- **미리보기**는 저장하지 않고 50행을 보여줍니다. 앞 단계가 한 번은 실행되어 있어야 합니다.
- **테스트**: `not_null`, `unique`(여러 컬럼은 쉼표로), `accepted_values`, `min_rows`. 테스트가 실패하면 새 결과를 버리고 **마지막으로 통과한 테이블을 유지**하며, 뒤의 작업은 건너뜁니다. 실패한 행 예시 5개가 실행 기록에 남습니다.
- **컬럼 설명과 동의어**: `price`에 `가격, 판매가` 같은 동의어를 적어 두면 챗봇이 질문 속 단어를 컬럼으로 해석합니다.

DuckDB SQL 문법을 사용합니다. `DROP`, `INSERT`, 파일 읽기 함수 같은 문장은 저장되지 않습니다.

## 지식 그래프 만들기

**지식 그래프** 노드는 마트 테이블을 엔티티(노드)와 관계(엣지)로 바꿉니다.

1. 그래프 노드 앞에 마트 모델들을 연결하고 한 번 실행하세요.
2. 그래프 노드에서 **자동 제안**을 누르세요. Tide가 테이블 모양을 보고 제안합니다.
   - 값이 모두 유일한 `id`, `*_id`, `sku`, `code` 컬럼 → 엔티티 키
   - `name`, `title` 컬럼 → 엔티티 이름
   - 반복되는 범주 값(카테고리, 도시) → 별도 엔티티와 `IN_…` 관계
   - 다른 엔티티의 키와 같은 이름의 컬럼(`customer_id`) → `HAS_…` 관계
3. 제안마다 이유가 표시됩니다. 필요한 것만 고르고 한국어 이름을 붙인 뒤 **저장**하세요. 확정하기 전에는 아무것도 저장되지 않습니다.

그래프는 `graph.nodes`, `graph.edges` 테이블에 저장됩니다. 엔티티마다 출처 테이블과 생성 실행이 기록되므로, **리니지** 화면에서 그래프 → 마트 → staging → raw → 원천까지 거꾸로 따라갈 수 있습니다.

## 챗봇과 MCP

AI 스튜디오와 MCP는 같은 도구를 사용합니다.

| 도구 | 하는 일 |
| --- | --- |
| `graph_overview` | 엔티티·관계 종류와 개수 |
| `search_entities` | 이름·키·속성으로 엔티티 검색 |
| `get_entity` | 엔티티 속성, 이웃, 출처 테이블 |
| `lineage` | 데이터셋·엔티티의 원천부터의 경로 |
| `list_datasets` | 테이블 목록, 컬럼 설명·동의어, 갱신 시각 |
| `query_sql` | 읽기 전용 SELECT (최대 200행) |
| `ask` | 위 도구로 만든 출처 포함 답변 |

Claude Code에 연결하기:

```bash
claude mcp add --transport http tide http://localhost:4318/mcp
```

Claude Desktop처럼 명령 실행 방식만 지원하는 클라이언트, LLM 설정 방법은 [MCP와 챗봇 문서](docs/mcp.md)를 확인하세요.

**LLM 없이(규칙 모드)** 도 엔티티 검색, 2단계 관계 탐색, 평균·합계·최대·최소·개수, 출처 질문에 답합니다. 해석하지 못한 질문에는 답을 지어내지 않고 지원하는 질문 유형을 안내합니다. **AI 스튜디오 → AI 설정**에서 Anthropic(Claude), OpenAI 호환 API, Ollama를 연결하면 LLM이 같은 도구를 호출해 자유 질문에 답합니다. 모든 답에는 `규칙 모드` 또는 `LLM: 제공자` 표시와 사용한 데이터셋·갱신 시각·실행 ID가 붙습니다.

### 샘플 치우기

샘플 워크플로의 테이블 이름(`customers`, `orders` 등)과 엔티티 이름(`Customer`, `Order` 등)은 워크스페이스에서 하나만 쓸 수 있습니다. 같은 이름을 내 데이터에 쓰려면 샘플 워크플로를 삭제할 때 **테이블과 지식 그래프 데이터도 함께 삭제**를 선택하세요. 샘플은 **새 워크플로 → 커머스 샘플**로 다시 만들 수 있습니다.

## 반복 실행 예약하기

**스케줄**에서 워크플로마다 여러 예약(매일 또는 요일 선택, `Asia/Seoul`·`UTC`)을 등록하고 일시정지·즉시 실행할 수 있습니다. 26주 실행 캘린더에서 날짜별 성공·실패와 로그를 봅니다.

- 노드마다 **재시도**(0~3회, 2초 간격)를 설정할 수 있습니다.
- 한 노드가 실패하면 그 노드에 연결된 뒤 작업만 건너뛰고, 독립된 다른 분기는 계속 실행합니다.
- 원천 뒤에 다른 원천을 연결하면 순서대로 실행합니다(예: 목록 크롤러 → 상세 크롤러).
- 실행 중인 작업은 **실행 취소**로 멈출 수 있습니다. 진행 중인 크롤러는 즉시 종료되고 나머지 작업은 건너뜁니다.
- 비밀번호 오류처럼 다시 해도 같은 결과인 실패는 재시도하지 않습니다.
- 같은 워크플로를 동시에 두 번 실행하지 않습니다. 실행은 서버 안에서 하나씩 처리되므로 긴 크롤러가 끝날 때까지 다른 워크플로는 대기합니다.
- 서버가 비정상 종료되면 다음 시작 때 남은 크롤러 프로세스를 정리하고 중단된 실행을 실패로 표시합니다.
- 컴퓨터와 컨테이너가 켜져 있어야 예약이 동작합니다. 꺼져 있던 동안 지난 예약은 재시작 시 한 번으로 합쳐 실행합니다.

## 데이터 보관

| 파일 | 내용 |
| --- | --- |
| `.data/warehouse.duckdb` | raw·staging·mart·graph 테이블 |
| `.data/state.json` | 워크플로, 스케줄, 크롤러, 최근 실행 1,000개, 데이터셋 메타데이터 |
| `.data/secrets.json` | DB 비밀번호, API 토큰, LLM 키 (권한 0600, 화면·API·내보내기에 나오지 않음) |
| `.data/uploads/` | 업로드한 파일 |

Docker에서는 `tide-data` 볼륨에 저장되며 `docker compose down`을 해도 유지됩니다. **데이터셋** 화면에서 테이블 미리보기, CSV 다운로드, 읽기 전용 SQL 콘솔을 사용할 수 있습니다.

v0.1의 `state.json`이 있으면 `state.v1-backup.json`으로 보관한 뒤 새 형식으로 시작합니다. v0.1 데이터는 자동으로 옮기지 않습니다.

## 현재 범위

지원하지 않는 기능: 로그인과 사용자별 권한, 원격·분산 실행기, 증분 모델, 기간 재처리, 크롤러별 패키지 설치, 임베딩 기반 의미 검색, SaaS 전용 커넥터(구글시트는 공개 CSV 주소를 HTTP 원천으로 사용). 계획은 [로드맵](docs/roadmap.md)에 있습니다.

## 로컬 개발

Node.js 24 이상과 Python 3이 필요합니다. 로컬 실행에서는 시스템의 `python3`로 크롤러를 실행하므로, 크롤러가 `requests`나 `beautifulsoup4`를 쓴다면 직접 설치하세요(`python3 -m pip install requests beautifulsoup4`). 다른 Python을 쓰려면 `TIDE_PYTHON`을 지정하세요.

```bash
npm install
npm start          # http://127.0.0.1:4318
npm test
npm run check
```

`HOST`, `PORT`, `DATA_DIR`로 주소와 저장 위치를 바꿀 수 있습니다. `localhost`·`127.0.0.1`이 아닌 이름으로 접속하려면 `TIDE_ALLOWED_HOSTS`에 추가하세요([보안](SECURITY.md#접속-주소-제한)).

## 문서

- [제품 기획서](docs/prd.md)
- [구조와 API](docs/architecture.md)
- [API 사용 예제](docs/api-cookbook.md)
- [MCP와 챗봇](docs/mcp.md)
- [로드맵](docs/roadmap.md)
- [가상 사용자 테스트 보고서](docs/persona-test-report.md) · [검증 기록](docs/verification.md)
- [기여 방법](CONTRIBUTING.md) · [보안](SECURITY.md)

Apache License 2.0을 적용합니다.
