import { EXAMPLE_CRAWLER } from "./samples.mjs";

export const STATE_VERSION = 2;
const now = () => new Date().toISOString();

const node = (id, type, label, x, y, config, retries = 0) => ({ id, type, label, x, y, retries, config });

export function commerceWorkflow() {
  const nodes = [
    node("src-products", "source", "상품 가격 수집", 40, 40, { kind: "sample", sample: "product_prices", table: "product_prices", mode: "replace" }),
    node("src-customers", "source", "고객 수집", 40, 240, { kind: "sample", sample: "customers", table: "customers", mode: "replace" }),
    node("src-orders", "source", "주문 수집", 40, 440, { kind: "sample", sample: "orders", table: "orders", mode: "replace" }),
    node("stg-products", "model", "가격 정제", 320, 40, {
      name: "stg_product_prices",
      layer: "staging",
      materialized: "table",
      description: "형식이 잘못된 행을 제외하고 상품·날짜별 마지막 값만 남깁니다.",
      sql: `with typed as (
  select
    trim(cast(sku as varchar)) as sku,
    trim(cast(name as varchar)) as name,
    coalesce(nullif(trim(cast(category as varchar)), ''), '미분류') as category,
    try_cast(price as double) as price,
    try_cast(previous_price as double) as previous_price,
    try_cast(date as date) as date,
    _tide_row
  from {{ source('product_prices') }}
)
select sku, name, category, price, previous_price, date
from typed
where sku <> '' and name <> '' and price > 0 and previous_price > 0 and date is not null
qualify row_number() over (partition by sku, date order by _tide_row desc) = 1`,
      tests: [
        { type: "not_null", column: "sku, name" },
        { type: "unique", column: "sku, date" },
      ],
      columns: [],
    }),
    node("mart-products", "model", "상품 최신 가격 마트", 600, 40, {
      name: "product_latest",
      layer: "mart",
      materialized: "table",
      description: "상품별 가장 최근 가격과 이전 가격 대비 변동률입니다.",
      sql: `select
  sku, name, category, price, previous_price, date,
  round((price / previous_price - 1) * 100, 2) as change_percent
from {{ ref('stg_product_prices') }}
qualify row_number() over (partition by sku order by date desc) = 1`,
      tests: [
        { type: "unique", column: "sku" },
        { type: "min_rows", min: 1 },
      ],
      columns: [
        { name: "name", description: "상품명", synonyms: ["상품명", "상품", "제품"] },
        { name: "category", description: "상품 카테고리", synonyms: ["카테고리", "분류"] },
        { name: "price", description: "최신 판매 가격(원)", synonyms: ["가격", "판매가", "단가"] },
        { name: "previous_price", description: "직전 가격(원)", synonyms: ["이전 가격", "직전 가격"] },
        { name: "change_percent", description: "이전 가격 대비 변동률(%)", synonyms: ["변동률", "가격 변동", "상승률", "인상률", "오른", "올랐", "내린", "떨어진", "하락"] },
        { name: "date", description: "가격 기준일", synonyms: ["날짜", "기준일"] },
      ],
    }),
    node("mart-customers", "model", "고객 마트", 320, 240, {
      name: "dim_customers",
      layer: "mart",
      materialized: "table",
      description: "고객 기본 정보입니다.",
      sql: `select customer_id, name, city, tier
from {{ source('customers') }}`,
      tests: [
        { type: "unique", column: "customer_id" },
        { type: "accepted_values", column: "tier", values: ["VIP", "일반", "신규"] },
      ],
      columns: [
        { name: "name", description: "고객 이름", synonyms: ["고객명", "이름"] },
        { name: "city", description: "거주 도시", synonyms: ["도시", "지역"] },
        { name: "tier", description: "고객 등급", synonyms: ["등급"] },
      ],
    }),
    node("mart-orders", "model", "주문 마트", 600, 440, {
      name: "order_items",
      layer: "mart",
      materialized: "table",
      description: "주문마다 상품 최신 가격을 붙인 주문 금액입니다.",
      sql: `select
  o.order_id, o.customer_id, o.sku, p.name as product_name,
  o.quantity, p.price as unit_price, o.quantity * p.price as amount,
  cast(o.ordered_at as date) as ordered_at
from {{ source('orders') }} o
join {{ ref('product_latest') }} p using (sku)`,
      tests: [
        { type: "unique", column: "order_id" },
        { type: "not_null", column: "customer_id, sku" },
      ],
      columns: [
        { name: "quantity", description: "주문 수량", synonyms: ["수량", "개수"] },
        { name: "amount", description: "주문 금액(원) = 수량 × 단가", synonyms: ["매출", "주문 금액", "금액", "판매액"] },
        { name: "ordered_at", description: "주문일", synonyms: ["주문일", "주문 날짜"] },
      ],
    }),
    node("graph", "graph", "커머스 지식 그래프", 880, 240, {
      entities: [
        { name: "Product", label: "상품", model: "mart.product_latest", key: "sku", title: "name", properties: ["price", "previous_price", "change_percent", "date"] },
        { name: "Category", label: "카테고리", model: "mart.product_latest", key: "category", title: "category", properties: [] },
        { name: "Customer", label: "고객", model: "mart.dim_customers", key: "customer_id", title: "name", properties: ["tier", "city"] },
        { name: "City", label: "도시", model: "mart.dim_customers", key: "city", title: "city", properties: [] },
        { name: "Order", label: "주문", model: "mart.order_items", key: "order_id", title: "order_id", properties: ["quantity", "unit_price", "amount", "ordered_at"] },
      ],
      relations: [
        { type: "IN_CATEGORY", label: "카테고리에 속함", model: "mart.product_latest", from: { entity: "Product", column: "sku" }, to: { entity: "Category", column: "category" } },
        { type: "LIVES_IN", label: "거주", model: "mart.dim_customers", from: { entity: "Customer", column: "customer_id" }, to: { entity: "City", column: "city" } },
        { type: "PLACED", label: "주문함", model: "mart.order_items", from: { entity: "Customer", column: "customer_id" }, to: { entity: "Order", column: "order_id" } },
        { type: "CONTAINS", label: "포함", model: "mart.order_items", from: { entity: "Order", column: "order_id" }, to: { entity: "Product", column: "sku" } },
      ],
    }),
  ];
  const edges = [
    ["src-products", "stg-products"],
    ["stg-products", "mart-products"],
    ["src-customers", "mart-customers"],
    ["src-orders", "mart-orders"],
    ["mart-products", "mart-orders"],
    ["mart-products", "graph"],
    ["mart-customers", "graph"],
    ["mart-orders", "graph"],
  ].map(([source, target]) => ({ source, target }));
  return {
    id: "wf-commerce",
    name: "커머스 데이터에서 지식 그래프까지",
    description: "상품·고객·주문 샘플을 적재하고 SQL 모델로 정리한 뒤 챗봇이 쓰는 지식 그래프를 만듭니다.",
    updatedAt: now(),
    nodes,
    edges,
  };
}

export function createInitialState() {
  const timestamp = now();
  return {
    version: STATE_VERSION,
    workflows: [commerceWorkflow()],
    runs: [],
    datasets: [],
    connections: [],
    schedules: [],
    uploads: [],
    crawlers: [
      {
        id: "crawler-example",
        name: "경쟁사 가격 크롤러 (예제)",
        description: "네트워크 없이 내장 HTML을 파싱해 상품 가격을 출력하는 예제입니다.",
        code: EXAMPLE_CRAWLER,
        version: 1,
        versions: [{ version: 1, savedAt: timestamp, code: EXAMPLE_CRAWLER }],
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ],
    settings: { llm: { provider: "none", model: "", baseUrl: "" } },
  };
}

// Restart recovery: a run still marked running belonged to a process that no longer exists.
export function recoverInterruptedRuns(state) {
  for (const run of state.runs)
    if (["running", "queued"].includes(run.status)) {
      run.status = "failed";
      run.finishedAt = now();
      run.error = "서버가 재시작되어 실행이 중단되었습니다.";
      for (const n of run.nodes)
        if (["running", "pending"].includes(n.status)) {
          n.status = n.status === "running" ? "failed" : "skipped";
          if (n.status === "failed") {
            n.error = "서버가 재시작되어 실행이 중단되었습니다.";
            n.attempts = Math.max(n.attempts ?? 0, 1);
            n.logs = [...(n.logs ?? []), n.error];
          } else n.logs = [...(n.logs ?? []), "서버 재시작으로 실행하지 않았습니다."];
        }
    }
  return state;
}
