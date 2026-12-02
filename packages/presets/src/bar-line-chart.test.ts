import { describe, expect, it } from "vitest";
import { parseScene, type SceneNode } from "@dojo-video-engine/schema";
import {
  barLineChartRoles,
  expandMacroNodeInput,
  resolveBarLineChartTiming,
} from "./macros.js";

const ctx = { width: 960, height: 540, fps: 30, duration: 240 };
const input = {
  macro: "barLineChart",
  id: "weekly",
  title: "Weekly signups",
  unit: "thousands",
  domain: { min: 0, max: 40 },
  data: [12, 18, 31, 24].map((value, i) => ({
    key: `w${i + 1}`,
    label: `W${i + 1}`,
    value,
  })),
};
const flatten = (n: SceneNode): SceneNode[] => [
  n,
  ...(n.children ?? []).flatMap(flatten),
];
function expand(overrides: Record<string, unknown> = {}, context = ctx) {
  const result = expandMacroNodeInput({ ...input, ...overrides }, context);
  if (!result.ok) throw Error(result.errors.join("\n"));
  const scene = parseScene({
    schemaVersion: 1,
    ...context,
    assets: {},
    nodes: result.nodes,
  });
  return scene.nodes[0]!;
}
function byId(root: SceneNode, id: string) {
  const result = flatten(root).find((n) => n.id === id);
  if (!result) throw Error(`Missing ${id}`);
  return result;
}

describe("shared bar/line chart", () => {
  it("rejects canvases too short for separated readable label rows", () => {
    expect(expandMacroNodeInput(input, { ...ctx, height: 180 }).ok).toBe(false);
  });
  it("places independent bar tips, markers and line points on one zero-based scale", () => {
    const chart = expand(),
      roles = barLineChartRoles(
        "weekly",
        input.data.map((d) => d.key),
      );
    const line = byId(chart, roles.line),
      baseline = Number(byId(chart, roles.axis).style!.top);
    if (line.shape?.kind !== "polyline") throw Error("Missing native polyline");
    const x: number[] = [],
      heights: number[] = [];
    for (const [i, role] of roles.points.entries()) {
      const bar = byId(chart, role.bar),
        marker = byId(chart, role.marker),
        p = line.shape.points[i]!;
      const center = Number(bar.style!.left) + Number(bar.style!.width) / 2;
      const tip = Number(bar.style!.top),
        height = Number(bar.style!.height);
      x.push(center);
      heights.push(height);
      expect(
        Number(line.style!.left) + p.x * Number(line.style!.width),
      ).toBeCloseTo(center, 10);
      expect(
        Number(line.style!.top) + p.y * Number(line.style!.height),
      ).toBeCloseTo(tip, 10);
      expect(
        Number(marker.style!.left) + Number(marker.style!.width) / 2,
      ).toBeCloseTo(center, 10);
      expect(
        Number(marker.style!.top) + Number(marker.style!.height) / 2,
      ).toBeCloseTo(tip, 10);
      expect(tip + height).toBeCloseTo(baseline, 10);
      expect(byId(chart, role.label).text).toBe(input.data[i]!.label);
      expect(byId(chart, role.value).text).toBe(String(input.data[i]!.value));
    }
    expect(new Set(x).size).toBe(4);
    expect(x[1]! - x[0]!).toBeCloseTo(x[3]! - x[2]!, 10);
    heights.forEach((n, i) =>
      expect(n / heights[0]!).toBeCloseTo([1, 1.5, 31 / 12, 2][i]!, 10),
    );
    line.shape.points.forEach((p, i) =>
      expect(p.y).toBeCloseTo([0.7, 0.55, 0.225, 0.4][i]!, 10),
    );
  });
  it("keeps stable keys across label and value changes and uses one label/value set", () => {
    const plain = expand(),
      changed = expand({
        data: input.data.map((d, i) => ({
          ...d,
          label: i === 0 ? "Week one" : d.label,
          value: i === 2 ? 30 : d.value,
        })),
      });
    expect(flatten(changed).map((n) => n.id)).toEqual(
      flatten(plain).map((n) => n.id),
    );
    expect(
      flatten(changed).filter((n) => n.id.startsWith("weekly-label-")),
    ).toHaveLength(4);
    expect(
      flatten(changed).filter((n) => n.id.startsWith("weekly-value-")),
    ).toHaveLength(4);
    expect(byId(changed, "weekly-label-w1").text).toBe("Week one");
    expect(byId(changed, "weekly-value-w3").text).toBe("30");
  });
  it("supports fractions, negative and zero values without moving the zero baseline", () => {
    const values = [-5.5, 0, 5.5, 11];
    const chart = expand({
      domain: { min: -11, max: 22 },
      data: values.map((value, i) => ({
        key: `w${i + 1}`,
        label: `W${i + 1}`,
        value,
      })),
    });
    const line = byId(chart, "weekly-line"),
      baseline = Number(byId(chart, "weekly-axis").style!.top);
    if (line.shape?.kind !== "polyline") throw Error("Missing native polyline");
    for (const [i, value] of values.entries()) {
      const bar = byId(chart, `weekly-bar-w${i + 1}`),
        y =
          Number(line.style!.top) +
          line.shape.points[i]!.y * Number(line.style!.height);
      expect(
        value < 0
          ? Number(bar.style!.top)
          : Number(bar.style!.top) + Number(bar.style!.height),
      ).toBeCloseTo(baseline);
      expect(
        value < 0
          ? Number(bar.style!.top) + Number(bar.style!.height)
          : Number(bar.style!.top),
      ).toBeCloseTo(y);
    }
    expect(byId(chart, "weekly-bar-w2").style!.height).toBe(0);
  });
  it("reveals lines after the bars settle, keeps geometry static, and can retime without regenerating text", () => {
    const plain = expand({ barRevealFrames: 30, lineRevealFrames: 15 });
    const slow = expand({ barRevealFrames: 60, lineRevealFrames: 15 });
    const stripTiming = (node: SceneNode): unknown => {
      const {
        animations: _a,
        from: _f,
        duration: _d,
        children,
        ...rest
      } = node;
      return { ...rest, children: children?.map(stripTiming) };
    };
    expect(stripTiming(plain)).toEqual(stripTiming(slow));
    expect(byId(slow, "weekly-line-marks")).toMatchObject({
      from: 60,
      duration: 180,
    });
    for (const key of input.data.map((d) => d.key)) {
      const bar = byId(slow, `weekly-bar-${key}`);
      expect(bar.animations).toHaveLength(2);
      for (const animation of bar.animations!) {
        if (animation.kind !== "keyframes")
          throw Error("Expected native keyframes");
        expect(animation.frames.map((f) => f.frame)).toEqual([0, 60]);
      }
    }
    const still = expand({ duration: 1 });
    expect(byId(still, "weekly-line-marks")).toMatchObject({
      from: 0,
      duration: 1,
      animations: [],
    });
    expect(byId(still, "weekly-bar-w1").animations).toEqual([]);
    expect(
      resolveBarLineChartTiming({
        duration: 240,
        fps: 30,
        barRevealFrames: 60,
        lineRevealFrames: 15,
      }),
    ).toEqual({
      barRevealFrames: 60,
      lineRevealFrames: 15,
      lineFrom: 60,
      lineDuration: 180,
    });
  });
  it.each([
    { barRevealSeconds: 2 },
    { domain: { min: 1, max: 40 } },
    { domain: { min: 0, max: 24 } },
    { domain: { min: 40, max: 0 } },
    { domain: { min: -1e308, max: 1e308 } },
    {
      data: [
        { key: "x", label: "a", value: 1 },
        { key: "x", label: "b", value: 2 },
      ],
    },
    {
      data: [
        { key: "x", label: "a", value: NaN },
        { key: "y", label: "b", value: 2 },
      ],
    },
    {
      data: [
        { key: "space key", label: "a", value: 1 },
        { key: "y", label: "b", value: 2 },
      ],
    },
    { barRevealFrames: 240 },
    { barRevealFrames: 200, lineRevealFrames: 40 },
    { lineRevealFrames: -1 },
  ])("rejects ambiguous or misleading input %j", (change) => {
    expect(expandMacroNodeInput({ ...input, ...change }, ctx).ok).toBe(false);
  });
});

it("retains exact old bar, line and comparison expansion bytes", async () => {
  // Digests captured from the retained 1.3.2-rc.0 tarball, not regenerated from
  // this source. R38 adds a new macro rather than changing retained semantics.
  const digest = async (value: unknown) =>
    [
      ...new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(JSON.stringify(value)),
        ),
      ),
    ]
      .map((n) => n.toString(16).padStart(2, "0"))
      .join("");
  for (const [kind, expected] of [
    ["bar", "3368caaf5a2ed9b18f642296067de54e3e600590e79786c11b25595ef07e294f"],
    [
      "line",
      "1f0b42a67b4c467ae59d6cf1bfe1de4c157d6783222546fc0a6fac2137ea1a0a",
    ],
  ]) {
    expect(
      await digest(
        expandMacroNodeInput(
          {
            macro: "dataChart",
            id: "legacy",
            kind,
            domain: { min: -20, max: 80 },
            unit: "units",
            data: [
              { label: "A", value: -10 },
              { label: "B", value: 0 },
              { label: "C", value: 60 },
            ],
          },
          ctx,
        ),
      ),
    ).toBe(expected);
  }
  expect(
    await digest(
      expandMacroNodeInput(
        {
          macro: "comparisonChart",
          id: "legacy",
          kind: "line",
          unit: "%",
          domain: { min: 0, max: 100 },
          categories: ["Q1", "Q2"],
          series: [
            { name: "North", values: [35, 62] },
            { name: "South", values: [54, 41] },
          ],
        },
        ctx,
      ),
    ),
  ).toBe("fa5fc03e295217db1f375bbff0f0e3e68a7f7b033bb8d41ed0ae3db71a9c25aa");
});
