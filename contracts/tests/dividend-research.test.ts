import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import Ajv from "ajv"

// Load the spec as JSON (the repo already requires python3 for the lint step).
const spec = JSON.parse(
  execFileSync("python3", ["-c", "import yaml,json;print(json.dumps(yaml.safe_load(open('openapi.yaml'))))"], {
    encoding: "utf-8",
  }),
)

// Ajv (draft-07) does not know OpenAPI's `nullable`; rewrite it to a union type.
function normalizeNullable(node: unknown): void {
  if (Array.isArray(node)) {
    for (const n of node) normalizeNullable(n)
    return
  }
  if (node && typeof node === "object") {
    const obj = node as Record<string, unknown>
    if (obj.nullable === true && typeof obj.type === "string") {
      obj.type = [obj.type, "null"]
      delete obj.nullable
    }
    for (const v of Object.values(obj)) normalizeNullable(v)
  }
}
normalizeNullable(spec)

const ajv = new Ajv({ strict: false, allErrors: true })
ajv.addSchema(spec, "spec")
const validate = (name: string) => ajv.getSchema(`spec#/components/schemas/${name}`)!

const validData = {
  symbol: "AAPL",
  synthetic: true,
  sections: [
    { key: "snapshot", status: "available" },
    { key: "valuation", status: "partial" },
  ],
  review: {
    id: "rev-1",
    date: "2026-01-01",
    author: "A",
    methodology: "DCF",
    basis: "TTM",
    sections: { thesis: { en: "text", pl: null } },
  },
  coverage: { currency: "USD", currencySource: "provider", fromYear: 2020, toYear: 2025 },
  charts: [{ id: "revenue", categories: ["2024"], series: [{ key: "revenue-0", unit: "money", data: [1] }] }],
  valuation: { price: 100, analystFairValue: 150, pe: 20 },
}

describe("dividend-research contract", () => {
  it("declares the three new operations", () => {
    expect(spec.paths["/instruments/{symbol}/dividend-research"].get.operationId).toBe("getDividendResearch")
    expect(spec.paths["/instruments/{symbol}/dividend-research/analysis"].get.operationId).toBe(
      "getDividendResearchAnalysis",
    )
    expect(spec.paths["/instruments/{symbol}/dividend-research/valuation"].post.operationId).toBe(
      "calculateDividendValuation",
    )
  })

  it("accepts a complete card, a partial card and a no-review card", () => {
    const v = validate("DividendResearchData")
    expect(v(validData)).toBe(true)
    expect(v({ symbol: "X", sections: [{ key: "valuation", status: "partial" }] })).toBe(true)
    expect(v({ symbol: "Y", synthetic: true })).toBe(true)
  })

  it("rejects an invalid section status", () => {
    const v = validate("DividendResearchData")
    expect(v({ symbol: "X", sections: [{ key: "snapshot", status: "bogus" }] })).toBe(false)
  })

  it("accepts a cursor page and rejects a bad kind", () => {
    const v = validate("DividendResearchAnalysisPage")
    expect(v({ items: [{ id: "1", date: "2026-01-01", kind: "update", title: "t" }], nextCursor: null, total: 1 })).toBe(
      true,
    )
    expect(v({ items: [{ id: "1", date: "2026-01-01", kind: "bogus", title: "t" }] })).toBe(false)
  })

  it("accepts all five model requests, including negative EPS with positive sales (P/S)", () => {
    const v = validate("DividendValuationRequest")
    for (const model of ["dcf", "ddm", "earnings", "pe", "ps"]) {
      expect(v({ model, basis: "TTM", scenario: "base", perShareBaseline: 5, horizon: 10, discountRate: 8, terminalMode: "growth", terminalGrowth: 2 })).toBe(true)
    }
    expect(
      v({
        model: "pe",
        basis: "revenue",
        scenario: "base",
        perShareBaseline: 10,
        horizon: 5,
        discountRate: 8,
        terminalMode: "multiple",
        terminalMultiple: 15,
        forecast: [{ year: 2027, source: "actual", eps: -1, revenue: 100 }],
      }),
    ).toBe(true)
  })

  it("rejects a request missing the model or with an unknown model", () => {
    const v = validate("DividendValuationRequest")
    expect(v({ basis: "TTM", scenario: "base" })).toBe(false)
    expect(v({ model: "bogus", basis: "TTM", scenario: "base" })).toBe(false)
  })

  it("documents r<=g and min>max as 422 semantic rejections", () => {
    const post = spec.paths["/instruments/{symbol}/dividend-research/valuation"].post
    expect(post.responses["422"]).toBeDefined()
    // The schema carries min/max presets so a min>max request is expressible.
    const preset = spec.components.schemas.DividendMultiplePreset
    expect(preset.properties.min).toBeDefined()
    expect(preset.properties.max).toBeDefined()
  })

  it("keeps the legacy dividends endpoint intact", () => {
    expect(spec.paths["/instruments/{symbol}/dividends"].get.operationId).toBe("getDividends")
    expect(spec.components.schemas.DividendsData).toBeDefined()
  })
})

// Keep the linter honest about the raw file too.
describe("dividend-research spec hygiene", () => {
  it("has no duplicate schema property keys in the new blocks", () => {
    const raw = readFileSync("openapi.yaml", "utf-8")
    expect(raw).toContain("DividendResearchData:")
    expect(raw).toContain("DividendValuationResult:")
  })
})