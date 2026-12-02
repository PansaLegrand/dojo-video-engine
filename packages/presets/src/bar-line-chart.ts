import { z } from "zod/v3";
import {
  styleSchema,
  type SceneAnimation,
  type SceneNode,
  type SceneStyle,
} from "@dojo-video-engine/schema";
import type { MacroDefinition } from "./macros.js";
import { chartText } from "./data-chart.js";

const frame = z.number().int().nonnegative();
const key = z
  .string()
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/,
    "Use a stable 1–32 character ASCII data key, independent of its displayed label.",
  );
export const barLineChartParams = z
  .object({
    id: z.string().trim().min(1).optional(),
    title: z
      .string()
      .trim()
      .min(1)
      .max(72)
      .regex(/^[^\r\n\u2028\u2029]+$/u)
      .optional(),
    unit: chartText,
    domain: z
      .object({ min: z.number().finite(), max: z.number().finite() })
      .strict(),
    data: z
      .array(
        z
          .object({ key, label: chartText, value: z.number().finite() })
          .strict(),
      )
      .min(2)
      .max(8),
    fontFamily: styleSchema.shape.fontFamily,
    palette: z
      .object({
        background: styleSchema.shape.backgroundColor,
        text: styleSchema.shape.color,
        bars: styleSchema.shape.color,
        line: styleSchema.shape.color,
        axis: styleSchema.shape.color,
      })
      .strict()
      .optional(),
    from: frame.default(0),
    duration: z.number().int().positive().optional(),
    barRevealFrames: frame.optional(),
    lineRevealFrames: frame.optional(),
  })
  .strict()
  .superRefine((p, c) => {
    if (
      !(
        p.domain.min < p.domain.max &&
        Number.isFinite(p.domain.max - p.domain.min)
      )
    )
      c.addIssue({
        code: "custom",
        path: ["domain"],
        message: "Use a finite increasing domain shared by bars and line.",
      });
    if (p.domain.min > 0 || p.domain.max < 0)
      c.addIssue({
        code: "custom",
        path: ["domain"],
        message: "The shared bar/line domain must include zero.",
      });
    if (new Set(p.data.map((d) => d.key)).size !== p.data.length)
      c.addIssue({
        code: "custom",
        path: ["data"],
        message: "Each data point needs a distinct stable key.",
      });
    p.data.forEach((d, i) => {
      if (d.value < p.domain.min || d.value > p.domain.max)
        c.addIssue({
          code: "custom",
          path: ["data", i, "value"],
          message: "Value is outside the shared domain.",
        });
    });
  });

/** Semantic identities stay independent of labels, values, colors and timing. */
export function barLineChartRoles(id: string, keys: readonly string[]) {
  if (
    !id.trim() ||
    keys.length < 2 ||
    keys.length > 8 ||
    new Set(keys).size !== keys.length
  )
    throw Error("Supply a chart ID and 2–8 distinct stable data keys.");
  keys.forEach((value) => key.parse(value));
  return {
    root: id,
    axis: id + "-axis",
    domain: id + "-domain",
    title: id + "-title",
    bars: id + "-bars",
    lineMarks: id + "-line-marks",
    line: id + "-line",
    points: keys.map((key) => ({
      key,
      bar: `${id}-bar-${key}`,
      marker: `${id}-marker-${key}`,
      label: `${id}-label-${key}`,
      value: `${id}-value-${key}`,
    })),
  };
}

/** All clocks are chart-local integer frames. Explicit timings never silently
 * shrink: bars settle before the line appears, and at least one settled frame remains. */
export function resolveBarLineChartTiming(input: {
  duration: number;
  fps: number;
  barRevealFrames?: number;
  lineRevealFrames?: number;
}) {
  if (
    !Number.isInteger(input.duration) ||
    input.duration < 1 ||
    !Number.isFinite(input.fps) ||
    input.fps <= 0
  )
    throw Error(
      "Supply a positive duration in integer frames and a finite positive fps.",
    );
  const barRevealFrames =
    input.barRevealFrames ??
    Math.min(input.duration - 1, Math.max(1, Math.round(input.fps * 0.8)));
  const lineRevealFrames =
    input.lineRevealFrames ??
    Math.min(
      input.duration - barRevealFrames - 1,
      Math.max(1, Math.round(input.fps * 0.5)),
    );
  if (
    ![barRevealFrames, lineRevealFrames].every(
      (n) => Number.isInteger(n) && n >= 0,
    ) ||
    barRevealFrames + lineRevealFrames >= input.duration
  )
    throw Error(
      "barRevealFrames + lineRevealFrames must fit before the chart's last frame; use nonnegative integer frame counts.",
    );
  return {
    barRevealFrames,
    lineRevealFrames,
    lineFrom: barRevealFrames,
    lineDuration: input.duration - barRevealFrames,
  };
}

const box = (
  left: number,
  top: number,
  width: number,
  height: number,
): SceneStyle => ({ position: "absolute", left, top, width, height });

export const barLineChartMacro: MacroDefinition<
  z.infer<typeof barLineChartParams>
> = {
  name: "barLineChart",
  description:
    "Editable bars and a straight line from the SAME ordered data and explicit zero-containing domain. Supply 2–8 data:{key,label,value} points; key is stable identity independent of display text. Shared plot geometry keeps line points exactly at bar tips. Bars settle before line reveal. Use barRevealFrames/lineRevealFrames for timing, title/unit/fontFamily and palette:{background,text,bars,line,axis} for appearance. Output uses stable keyed native bar, marker, label and value nodes; follow-up edits can preserve manually edited labels/colors.",
  usage:
    '{"macro":"barLineChart","id":"weekly","title":"Weekly signups","unit":"thousands","domain":{"min":0,"max":40},"data":[{"key":"w1","label":"W1","value":12},{"key":"w2","label":"W2","value":18},{"key":"w3","label":"W3","value":31},{"key":"w4","label":"W4","value":24}],"barRevealFrames":30,"lineRevealFrames":15}',
  params: barLineChartParams,
  expand(p, runtime) {
    const id = runtime.uniqueId(p.id ?? "bar-line-chart");
    const { width, height, fps } = runtime.ctx;
    if (![width, height].every((n) => Number.isFinite(n) && n > 0))
      throw Error("Use finite positive chart dimensions.");
    if (height < 240)
      throw Error(
        "Use a chart at least 240 pixels high for separated readable title, category and value rows.",
      );
    const duration = p.duration ?? runtime.ctx.duration - p.from;
    const timing = resolveBarLineChartTiming({
      duration,
      fps,
      barRevealFrames: p.barRevealFrames,
      lineRevealFrames: p.lineRevealFrames,
    });
    const roles = barLineChartRoles(
      id,
      p.data.map((d) => d.key),
    );
    const short = Math.min(width, height),
      left = width * 0.08,
      top = height * 0.27,
      plotWidth = width * 0.84,
      plotHeight = height * 0.45;
    const slot = plotWidth / p.data.length,
      radius = Math.max(3, short * 0.009),
      palette = p.palette ?? {};
    const ordinate = (v: number) =>
      (p.domain.max - v) / (p.domain.max - p.domain.min);
    const points = p.data.map((d, i) => ({
      x: (i + 0.5) / p.data.length,
      y: ordinate(d.value),
    }));
    const baseline = top + plotHeight * ordinate(0);
    const grow = (
      property: SceneAnimation["property"],
      start: number,
      end: number,
      frames: number,
    ): SceneAnimation[] =>
      frames
        ? [
            {
              kind: "keyframes",
              property,
              frames: [
                { frame: 0, value: start },
                { frame: frames, value: end },
              ],
            },
          ]
        : [];
    const label = (
      nodeId: string,
      text: string,
      x: number,
      y: number,
      available: number,
      size: number,
      align: "left" | "center" = "center",
    ): SceneNode => {
      const fontSize = Math.min(
        size,
        (available * 0.92) / Math.max(1, Array.from(text).length * 0.6),
      );
      if (fontSize < 16)
        throw Error(
          `Chart label "${text}" cannot fit legibly. Use fewer categories, shorter labels or a wider chart.`,
        );
      return {
        id: nodeId,
        type: "text",
        text,
        style: {
          ...box(x, y, available, Math.max(height * 0.065, fontSize * 1.2)),
          fontFamily: p.fontFamily ?? "Inter",
          fontSize,
          lineHeight: 1.1,
          color: palette.text ?? "#f1f5f9",
          textAlign: align,
        },
      };
    };
    const children: SceneNode[] = [
      {
        id: roles.axis,
        type: "div",
        style: {
          ...box(left, baseline, plotWidth, Math.max(1, short * 0.003)),
          backgroundColor: palette.axis ?? "#94a3b8",
        },
      },
      label(
        roles.domain,
        `${p.domain.min} – ${p.domain.max} (${p.unit})`,
        left,
        height * 0.15,
        plotWidth,
        Math.max(16, short * 0.034),
        "left",
      ),
    ];
    if (p.title)
      children.push(
        label(
          roles.title,
          p.title,
          left,
          height * 0.04,
          plotWidth,
          Math.max(20, short * 0.065),
          "left",
        ),
      );
    const bars: SceneNode[] = [],
      lineMarks: SceneNode[] = [
        {
          id: roles.line,
          type: "shape",
          shape: { kind: "polyline", points },
          style: {
            ...box(left, top, plotWidth, plotHeight),
            stroke: palette.line ?? "#7de0d3",
            strokeWidth: Math.max(2, short * 0.006),
            fill: "transparent",
            strokeLineJoin: "round",
          },
        },
      ];
    p.data.forEach((d, i) => {
      const point = points[i]!,
        role = roles.points[i]!,
        x = left + plotWidth * point.x,
        y = top + plotHeight * point.y,
        tipDistance = Math.abs(y - baseline),
        barTop = Math.min(y, baseline);
      bars.push({
        id: role.bar,
        type: "shape",
        shape: { kind: "rect" },
        style: {
          ...box(x - slot * 0.27, barTop, slot * 0.54, tipDistance),
          fill: palette.bars ?? "#f4a58a",
        },
        animations: [
          ...grow("height", 0, tipDistance, timing.barRevealFrames),
          ...grow("top", baseline, barTop, timing.barRevealFrames),
        ],
      });
      lineMarks.push({
        id: role.marker,
        type: "shape",
        shape: { kind: "ellipse" },
        style: {
          ...box(x - radius, y - radius, radius * 2, radius * 2),
          fill: palette.line ?? "#7de0d3",
        },
      });
      children.push(
        label(
          role.label,
          d.label,
          x - slot / 2,
          height * 0.78,
          slot,
          Math.max(16, short * 0.04),
        ),
        label(
          role.value,
          String(d.value),
          x - slot / 2,
          height * 0.865,
          slot,
          Math.max(16, short * 0.042),
        ),
      );
    });
    children.push({
      id: roles.bars,
      type: "div",
      style: box(0, 0, width, height),
      children: bars,
    });
    children.push({
      id: roles.lineMarks,
      type: "div",
      from: timing.lineFrom,
      duration: timing.lineDuration,
      style: { ...box(0, 0, width, height), overflow: "hidden" },
      animations: grow(
        "width",
        left + slot / 2 - radius - 1,
        left + plotWidth - slot / 2 + radius + 1,
        timing.lineRevealFrames,
      ),
      children: lineMarks,
    });
    return {
      id,
      type: "div",
      from: p.from,
      duration,
      style: {
        ...box(0, 0, width, height),
        backgroundColor: palette.background ?? "#101820",
      },
      children,
    };
  },
};
