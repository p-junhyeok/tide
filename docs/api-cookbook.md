# API 사용 예제

웹 화면에서 하는 모든 작업은 HTTP API로도 할 수 있습니다. 경로 목록은 [구조 문서](architecture.md#api)에 있고, 이 문서는 요청 본문 형식을 예제로 보여 줍니다. 예제는 `B=http://localhost:4318`을 가정합니다.

규칙:

- JSON 요청에는 `Content-Type: application/json`이 필요합니다. 본문이 없어도 되는 요청은 실행(`/run`), 연결 테스트(`/test`), 실행 취소(`/cancel`)입니다.
- `PUT`은 **전체 교체**입니다. 일부 필드만 보내면 나머지가 비어 있다는 오류가 납니다. 먼저 `GET /api/state`로 현재 값을 읽고 고쳐서 보내세요.
- 오류는 `{ "error": "설명" }`과 4xx 상태 코드입니다.

## 파일 업로드

본문에 파일 내용을 그대로 보냅니다. 형식은 이름의 확장자로 정합니다(`.csv`, `.json`, `.jsonl`/`.ndjson`, `.parquet`, `.db`/`.sqlite`).

```bash
curl -s -X POST "$B/api/uploads?name=orders.csv" \
  -H 'Content-Type: application/octet-stream' --data-binary @orders.csv
# → {"id":"upload-…","name":"orders.csv","format":"csv","size":1234}
```

## 연결 만들기

비밀 정보는 `secret` 객체로 보냅니다. 응답에는 `hasSecret`만 돌아옵니다.

```bash
# PostgreSQL (MySQL은 type: "mysql", sslmode 없음)
curl -s -X POST $B/api/connections -H 'Content-Type: application/json' -d '{
  "name": "운영 DB 읽기", "type": "postgres",
  "host": "host.docker.internal", "port": 5432, "database": "shop", "user": "reader",
  "sslmode": "prefer", "secret": { "password": "…" }
}'

# HTTP API (auth: none | bearer | header)
curl -s -X POST $B/api/connections -H 'Content-Type: application/json' -d '{
  "name": "주문 API", "type": "http", "url": "https://api.example.com/v1",
  "auth": "header", "headerName": "X-API-Key", "secret": { "token": "…" }
}'
```

## 워크플로 저장

`POST /api/workflows`로 빈 워크플로를 만들고, `PUT /api/workflows/:id`로 노드와 연결을 저장합니다.

```json
{
  "name": "주문 분석",
  "description": "",
  "nodes": [
    { "id": "src", "type": "source", "label": "주문 CSV", "x": 40, "y": 40, "retries": 0,
      "config": { "kind": "file", "uploadId": "upload-…", "table": "orders_csv", "mode": "replace" } },
    { "id": "stg", "type": "model", "label": "주문 정제", "x": 320, "y": 40, "retries": 0,
      "config": {
        "name": "stg_orders", "layer": "staging", "materialized": "table",
        "sql": "select order_id, try_cast(amount as double) as amount, region from {{ source('orders_csv') }} where amount is not null",
        "tests": [
          { "type": "unique", "column": "order_id" },
          { "type": "not_null", "column": "order_id, amount" },
          { "type": "accepted_values", "column": "region", "values": ["서울", "부산", "대구"] },
          { "type": "min_rows", "min": 1 }
        ],
        "columns": [{ "name": "amount", "description": "결제 금액(원)", "synonyms": ["결제액", "매출"] }]
      } },
    { "id": "graph", "type": "graph", "label": "지식 그래프", "x": 600, "y": 40, "retries": 0,
      "config": {
        "entities": [
          { "name": "ShopOrder", "label": "주문", "model": "staging.stg_orders", "key": "order_id", "title": "order_id", "properties": ["amount"] },
          { "name": "Region", "label": "지역", "model": "staging.stg_orders", "key": "region", "title": "region", "properties": [] }
        ],
        "relations": [
          { "type": "IN_REGION", "label": "지역", "model": "staging.stg_orders",
            "from": { "entity": "ShopOrder", "column": "order_id" }, "to": { "entity": "Region", "column": "region" } }
        ]
      } }
  ],
  "edges": [{ "source": "src", "target": "stg" }, { "source": "stg", "target": "graph" }]
}
```

원천 노드 `config`는 종류별로 다음 필드를 씁니다. 모든 종류에 `table`(적재할 `raw.<table>` 이름)과 `mode`(`replace`/`append`)가 있습니다.

| `kind` | 필드 |
| --- | --- |
| `sample` | `sample`: `product_prices`, `customers`, `orders` |
| `file` | `uploadId` |
| `sqlite` | `uploadId`, `sourceTable` |
| `http` | `url`(전체 주소, 또는 연결이 있으면 경로), `connectionId?`, `recordsPath?`(예: `data.items`), `pagination?`: `{ "type": "page", "param": "page", "start": 1, "maxPages": 5 }` |
| `postgres` · `mysql` | `connectionId`, `sourceTable`(예: `public.orders`) 또는 `query`(원천 DB 문법의 SQL) |
| `crawler` | `crawlerId`, `params?`(객체, `TIDE_PARAMS`로 전달), `timeoutSeconds?`(1~3600, 기본 300) |

연결선은 실행 순서와 의존 관계를 뜻합니다. 원천 뒤에 다른 원천을 연결하면 앞 원천이 끝난 뒤 실행합니다. 모델의 `{{ source() }}`/`{{ ref() }}`가 같은 워크플로의 작업을 가리키면 그 작업이 앞쪽에 연결되어 있어야 합니다. 다른 워크플로가 만든 테이블을 참조할 때는 연결선이 필요 없지만, 그 워크플로를 먼저 실행해 두어야 합니다.

엔티티 이름(`ShopOrder` 등)은 워크스페이스 전체에서 하나의 그래프만 쓸 수 있습니다.

## 실행과 취소

```bash
curl -s -X POST $B/api/workflows/$WF/run                 # 202 {"runId": "...", "status": "queued"}
curl -s $B/api/runs/$RUN                                 # 진행 상황 (nodes[].status, logs, tests)
curl -s -X POST $B/api/runs/$RUN/cancel                  # 202, 끝난 실행이면 409
curl -s -X POST "$B/api/workflows/$WF/run?wait=true"     # 끝날 때까지 기다림
```

실행 상태는 `queued`, `running`, `succeeded`, `failed`, `cancelled`입니다. 실패하면 `run.error`에 첫 실패 노드와 원인이 들어갑니다. `trigger`는 `manual`(직접 실행), `scheduled`(예약), `schedule-test`(스케줄의 **지금 실행**)입니다. 지금 실행도 스케줄의 `lastRunId`·`lastRunAt`을 갱신하지만 다음 예약 시각은 바꾸지 않습니다.

## 모델 미리보기

```bash
curl -s -X POST $B/api/workflows/$WF/preview -H 'Content-Type: application/json' \
  -d '{"nodeId": "stg", "sql": "select region, count(*) from {{ source('"'"'orders_csv'"'"') }} group by 1"}'
```

`sql`을 생략하면 저장된 SQL을 씁니다. 저장하지 않은 노드 구성으로 미리 보려면 `nodes`, `edges`도 함께 보내세요. 앞 단계가 한 번은 실행되어 있어야 합니다.

## 크롤러

```bash
curl -s -X POST $B/api/crawlers -H 'Content-Type: application/json' \
  -d '{"name": "가격 수집", "description": "", "code": "import json\nprint(json.dumps([{\"a\": 1}]))"}'
curl -s -X POST $B/api/crawlers/$ID/test-run -H 'Content-Type: application/json' -d '{"params": {"shop": "A"}, "timeoutSeconds": 30}'
curl -s -X POST $B/api/crawlers/test-run -H 'Content-Type: application/json' -d '{"code": "print(\"[]\")"}'   # 저장 전 코드
```

테스트 실행의 기본 시간 제한은 60초입니다(워크플로 실행은 300초). 결과는 최대 20행과 표준 오류 로그입니다.

## 스케줄

```bash
curl -s -X POST $B/api/schedules -H 'Content-Type: application/json' -d '{
  "name": "평일 아침", "workflowId": "'$WF'", "frequency": "weekly",
  "time": "09:00", "daysOfWeek": [1,2,3,4,5], "timezone": "Asia/Seoul", "enabled": true
}'
curl -s -X POST $B/api/schedules/$SID/toggle -H 'Content-Type: application/json' -d '{"enabled": false}'
```

`frequency`는 `daily` 또는 `weekly`, `daysOfWeek`는 일요일 0 ~ 토요일 6, `timezone`은 `Asia/Seoul` 또는 `UTC`입니다. `toggle`은 켜고 끄는 값을 `enabled`로 명시해야 합니다.

## 그래프 자동 제안

```bash
curl -s -X POST $B/api/graph/suggest -H 'Content-Type: application/json' -d '{"tables": ["staging.stg_orders"]}'
```

`tables`를 생략하면 모든 마트 테이블을 대상으로 합니다. 다른 항목을 보내면 400입니다. 결과는 저장되지 않으며, 원하는 항목을 그래프 노드 `config`에 넣어 워크플로를 저장해야 반영됩니다.

## 워크플로 삭제

```bash
curl -s -X DELETE $B/api/workflows/$WF                   # 정의만 삭제, 테이블은 유지
curl -s -X DELETE "$B/api/workflows/$WF?dropData=true"   # 테이블, 그래프 데이터, 데이터셋 정보까지 삭제
```

샘플 워크플로(`wf-commerce`)를 `dropData=true`로 지우면 샘플 테이블 이름(`customers`, `orders` 등)과 엔티티 이름(`Customer`, `Order` 등)을 내 데이터에 쓸 수 있습니다. 샘플은 `POST /api/workflows {"template": "commerce"}`로 다시 만들 수 있습니다.
