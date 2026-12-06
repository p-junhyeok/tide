# MCP와 챗봇

Tide의 지식베이스는 [Model Context Protocol](https://modelcontextprotocol.io) 서버로 제공됩니다. Claude 같은 AI 에이전트는 이 서버의 도구로 지식 그래프를 탐색하고, 마트를 SQL로 집계하고, 리니지로 출처를 확인합니다. 앱 안의 AI 스튜디오도 같은 도구를 씁니다.

## 연결하기

Tide가 실행 중이어야 합니다(`docker compose up -d` 또는 `npm start`).

### Claude Code

```bash
claude mcp add --transport http tide http://localhost:4318/mcp
```

### 명령 실행 방식 클라이언트 (Claude Desktop 등)

`bin/tide-mcp.mjs`는 표준 입출력을 Tide의 HTTP MCP 엔드포인트로 전달합니다. Node.js 24 이상이 필요하고, 저장소를 내려받은 경로를 지정합니다.

```json
{
  "mcpServers": {
    "tide": {
      "command": "node",
      "args": ["/path/to/tide/bin/tide-mcp.mjs"],
      "env": { "TIDE_URL": "http://127.0.0.1:4318" }
    }
  }
}
```

### 직접 호출

엔드포인트는 `POST /mcp`이며 JSON-RPC 2.0 메시지 하나를 받아 JSON으로 응답합니다(Streamable HTTP의 JSON 응답 방식). 지원 프로토콜 버전은 `2025-06-18`, `2025-03-26`, `2024-11-05`입니다.

```bash
curl -s http://localhost:4318/mcp -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"ask","arguments":{"question":"김민수가 주문한 상품은?"}}}'
```

## 도구

모든 도구는 읽기 전용입니다(`readOnlyHint: true`). 결과는 `content`의 JSON 텍스트와 `structuredContent`로 함께 반환합니다. 도구 오류는 `isError: true`로 표시합니다.

| 도구 | 입력 | 결과 |
| --- | --- | --- |
| `graph_overview` | 없음 | 엔티티 종류별 개수와 출처 테이블, 관계 종류별 개수 |
| `search_entities` | `query`, `entity?`, `limit?` | 점수순 엔티티(`id`, `title`, `properties`, `source_table`, `run_id`) |
| `get_entity` | `id` (예: `Customer:C-001`), `limit?` | 속성과 이웃(관계 이름, 방향, 이웃 엔티티), 출처 |
| `lineage` | `target` (예: `mart.order_items`, `Product`) | 원천부터의 경로(`paths`, `summary`)와 노드·엣지 |
| `list_datasets` | `layer?` | 데이터셋, 컬럼 설명·동의어, 건수, 갱신 시각, 생성 실행 |
| `query_sql` | `sql`, `limit?` | 컬럼, 행(최대 200), 사용한 테이블 |
| `ask` | `question` | 답변, 모드, 출처(데이터셋·갱신 시각·실행 ID), 사용한 엔티티 |

### `query_sql` 제한

- `SELECT` 또는 `WITH` 문 하나만 실행합니다.
- `raw`, `staging`, `mart`, `graph` 스키마의 테이블과 CTE만 참조할 수 있습니다. `information_schema`나 다른 데이터베이스는 조회할 수 없습니다.
- `read_csv`, `range` 같은 테이블 함수와 `getenv` 등 환경을 읽는 함수는 거부합니다.
- 결과는 최대 200행입니다.

## LLM 연결

LLM이 없으면 `ask`와 AI 스튜디오는 **규칙 모드**로 답합니다. 규칙 모드는 엔티티 검색, 2단계 관계 탐색, 컬럼 동의어를 이용한 집계(평균·합계·최대·최소·개수), 출처 질문을 처리합니다.

LLM을 연결하면 모델이 위 도구를 직접 골라 호출합니다(최대 8회). 설정은 **AI 스튜디오 → AI 설정** 또는 환경 변수로 합니다. 환경 변수가 화면 설정보다 우선합니다.

| 제공자 | 환경 변수 | 기본값 |
| --- | --- | --- |
| Anthropic (Claude) | `TIDE_LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY` | 모델 `claude-opus-5-5`, effort `medium` |
| OpenAI 호환 | `TIDE_LLM_PROVIDER=openai`, `OPENAI_API_KEY`, `TIDE_LLM_MODEL` | 주소 `https://api.openai.com/v1` (`TIDE_LLM_BASE_URL`로 변경) |
| Ollama | `TIDE_LLM_PROVIDER=ollama`, `TIDE_LLM_MODEL` | 주소 `http://127.0.0.1:11434` |

Docker에서는 `ANTHROPIC_API_KEY=... TIDE_LLM_PROVIDER=anthropic docker compose up -d`처럼 전달합니다. 컨테이너에서 내 컴퓨터의 Ollama를 쓰려면 주소를 `http://host.docker.internal:11434`로 지정하세요.

Anthropic 제공자는 공식 `@anthropic-ai/sdk`의 도구 실행기를 사용합니다. 안전 정책으로 요청이 거절되면 API가 다른 모델로 다시 시도하도록 `fallbacks: "default"`를 켭니다. 그래도 거절되면 오류로 표시합니다. 이 동작을 끄려면 `core/llm.mjs`의 `fallbacks`와 `betas` 항목을 제거하세요.

화면에서 저장한 API 키는 `.data/secrets.json`에만 저장되고 화면·API·내보내기에 다시 표시되지 않습니다.

## 답변 형식

```json
{
  "answer": "김민수(고객)과 연결된 상품 3개: USB-C 멀티 허브, 오가닉 그래놀라, 트레일 러닝 양말 (관계: 주문함, 포함)",
  "mode": "rules",
  "sources": [
    { "datasetId": "mart.dim_customers", "layer": "mart", "updatedAt": "…", "runId": "run-…" },
    { "datasetId": "mart.order_items", "layer": "mart", "updatedAt": "…", "runId": "run-…" }
  ],
  "entities": [{ "id": "Customer:C-001", "title": "김민수", "entity": "Customer" }],
  "toolCalls": [],
  "unanswered": false
}
```

`mode`는 `rules` 또는 `llm:<제공자>`입니다. `sources`가 비어 있으면 데이터로 답하지 못한 것입니다.

## 보안 경계

- `/mcp`는 브라우저의 다른 출처(Origin) 요청을 거부합니다. 로컬 주소에서 온 요청만 허용합니다.
- Tide에는 인증이 없습니다. MCP 엔드포인트를 공용 네트워크에 공개하지 마세요.
- MCP 도구는 데이터를 바꾸지 않습니다. 워크플로 실행이나 설정 변경은 MCP로 노출하지 않습니다.
