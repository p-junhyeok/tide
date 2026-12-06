const PRODUCTS = [
  ["SKU-001", "무선 노이즈 캔슬링 헤드폰", "전자기기", 129000],
  ["SKU-002", "기계식 키보드", "전자기기", 89000],
  ["SKU-003", "USB-C 멀티 허브", "전자기기", 45000],
  ["SKU-004", "데스크 조명", "리빙", 39000],
  ["SKU-005", "스테인리스 텀블러", "리빙", 24000],
  ["SKU-006", "에스프레소 원두 500g", "식품", 18000],
  ["SKU-007", "오가닉 그래놀라", "식품", 12000],
  ["SKU-008", "캔버스 토트백", "패션", 29000],
  ["SKU-009", "미니 블루투스 스피커", "전자기기", 59000],
  ["SKU-010", "노트북 스탠드", "리빙", 35000],
  ["SKU-011", "트레일 러닝 양말", "패션", 15000],
  ["SKU-012", "드립 커피 세트", "식품", 32000],
];

function productPrices() {
  const rows = [];
  for (let day = 0; day < 8; day++)
    for (let i = 0; i < PRODUCTS.length; i++) {
      const [sku, name, category, base] = PRODUCTS[i];
      const step = ((i % 5) - 2) * 0.0125;
      rows.push({
        sku,
        name,
        category,
        price: Math.round((base * (1 + step * day)) / 100) * 100,
        previous_price:
          Math.round((base * (1 + step * Math.max(0, day - 1))) / 100) * 100,
        date: `2026-11-${String(17 + day).padStart(2, "0")}`,
      });
    }
  return [
    ...rows,
    structuredClone(rows[0]),
    structuredClone(rows[1]),
    { sku: "INVALID", name: "검사 예시", price: -1, previous_price: 100, date: "2026-11-24" },
  ];
}

const CUSTOMERS = [
  ["C-001", "김민수", "서울", "VIP"],
  ["C-002", "이서연", "부산", "일반"],
  ["C-003", "박지훈", "서울", "일반"],
  ["C-004", "최유진", "대구", "VIP"],
  ["C-005", "정하늘", "인천", "일반"],
  ["C-006", "강도윤", "서울", "신규"],
  ["C-007", "윤서아", "광주", "일반"],
  ["C-008", "한지민", "부산", "신규"],
];

function customers() {
  return CUSTOMERS.map(([customer_id, name, city, tier]) => ({ customer_id, name, city, tier }));
}

function orders() {
  const rows = [];
  for (let i = 0; i < 30; i++) {
    const customer = CUSTOMERS[(i * 3) % CUSTOMERS.length][0];
    const product = PRODUCTS[(i * 5 + 2) % PRODUCTS.length][0];
    rows.push({
      order_id: `O-${String(1001 + i)}`,
      customer_id: customer,
      sku: product,
      quantity: (i % 3) + 1,
      ordered_at: `2026-11-${String(10 + (i % 15)).padStart(2, "0")}`,
    });
  }
  return rows;
}

export const SAMPLES = {
  product_prices: { label: "상품 가격 이력 (99건)", rows: productPrices },
  customers: { label: "고객 (8건)", rows: customers },
  orders: { label: "주문 (30건)", rows: orders },
};

export function sampleRecords(name) {
  const sample = SAMPLES[name];
  if (!sample) throw new Error(`알 수 없는 샘플 데이터입니다: ${name}`);
  return sample.rows();
}

export const EXAMPLE_CRAWLER = `"""경쟁사 가격 크롤러 (예제)

Tide 크롤러 실행 규칙
- TIDE_PARAMS 환경 변수: 노드 설정의 params(JSON)
- 결과: 표준 출력에 JSON 배열 또는 JSON Lines를 쓰거나,
  TIDE_OUTPUT_DIR 안에 output.csv / output.json / output.jsonl / output.parquet 파일을 씁니다.
- 진행 로그는 표준 오류(print(..., file=sys.stderr))로 남기세요.

이 예제는 네트워크 없이 동작하도록 내장 HTML을 파싱합니다.
실제 사이트는 requests.get(url).text 로 HTML을 받아 같은 방식으로 파싱하세요.
"""
import json
import os
import sys
from html.parser import HTMLParser

PARAMS = json.loads(os.environ.get("TIDE_PARAMS", "{}"))
SHOP = PARAMS.get("shop", "경쟁사A")

HTML = """
<ul class="products">
  <li data-sku="SKU-001"><span class="name">무선 노이즈 캔슬링 헤드폰</span><b class="price">125,000</b></li>
  <li data-sku="SKU-002"><span class="name">기계식 키보드</span><b class="price">91,000</b></li>
  <li data-sku="SKU-006"><span class="name">에스프레소 원두 500g</span><b class="price">17,500</b></li>
  <li data-sku="SKU-009"><span class="name">미니 블루투스 스피커</span><b class="price">57,900</b></li>
</ul>
"""


class ProductParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows, self.current, self.field = [], None, None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "li" and "data-sku" in attrs:
            self.current = {"sku": attrs["data-sku"], "shop": SHOP}
        elif self.current is not None and attrs.get("class") in ("name", "price"):
            self.field = attrs["class"]

    def handle_data(self, data):
        if self.current is not None and self.field:
            value = data.strip()
            self.current[self.field] = int(value.replace(",", "")) if self.field == "price" else value
            self.field = None

    def handle_endtag(self, tag):
        if tag == "li" and self.current:
            self.rows.append(self.current)
            self.current = None


parser = ProductParser()
parser.feed(HTML)
print(f"{SHOP}: {len(parser.rows)}개 상품을 읽었습니다.", file=sys.stderr)
print(json.dumps(parser.rows, ensure_ascii=False))
`;
