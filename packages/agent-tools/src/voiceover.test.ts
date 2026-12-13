import { describe, expect, it } from "vitest";
import {
  createSceneWorkspace,
  draftVoiceover,
  type VoiceoverPlacement,
} from "./index.js";

const scene = {
  schemaVersion: 1,
  width: 320,
  height: 180,
  duration: 20,
  fps: 30,
  assets: { music: { id: "music", type: "audio", src: "music.wav" } },
  nodes: [
    { id: "bed", type: "audio", assetId: "music", duration: 20, volume: 0.15 },
  ],
};
const clip: VoiceoverPlacement = {
  assetId: "local:abc-123",
  nodeId: "voice",
  expectedRevision: 0,
  src: "/media/audio/abc-123.mp3",
  durationSeconds: 0.701,
  mimeType: "audio/mpeg",
  fromFrame: 3,
};

describe("draftVoiceover", () => {
  it("stages all the measured speech and a duration extension, undo and redo as one edit", () => {
    const workspace = createSceneWorkspace(scene);
    const original = workspace.snapshot();
    const draft = draftVoiceover(workspace, clip);
    expect(workspace.snapshot()).toEqual(original);
    expect(draft.scene.duration).toBe(25);
    expect(draft.scene.assets[clip.assetId]).toEqual({
      id: clip.assetId,
      type: "audio",
      src: clip.src,
      metadata: { duration: 0.701, mimeType: "audio/mpeg" },
    });
    expect(draft.scene.nodes[1]).toMatchObject({
      id: "voice",
      type: "audio",
      assetId: clip.assetId,
      from: 3,
      duration: 22,
      volume: 1,
    });
    expect(draft.scene.nodes[0]).toEqual(original.scene.nodes[0]);
    workspace.commit(draft);
    expect(workspace.revision).toBe(1);
    workspace.undo();
    expect(workspace.read()).toEqual(original.scene);
    workspace.redo();
    expect(workspace.read()).toEqual(draft.scene);
  });

  it("keeps an exact frame duration and placement inside a longer scene", () => {
    const workspace = createSceneWorkspace({ ...scene, fps: 100 });
    const draft = draftVoiceover(workspace, {
      ...clip,
      durationSeconds: 0.07,
      volume: 0.8,
    });
    expect(draft.commands.map((c) => c.kind)).toEqual([
      "asset.set",
      "node.add",
    ]);
    expect(draft.scene.duration).toBe(20);
    expect(draft.scene.nodes[1]).toMatchObject({
      from: 3,
      duration: 7,
      volume: 0.8,
    });
  });

  it("requires the saved revision before draft and again at commit", () => {
    const workspace = createSceneWorkspace(scene);
    const stale = draftVoiceover(workspace, clip);
    workspace.commit([{ kind: "scene.set", duration: 60 }]);
    const latest = workspace.snapshot();
    expect(() => draftVoiceover(workspace, clip)).toThrow(/revision/i);
    expect(() => workspace.commit(stale)).toThrow(/revision/i);
    expect(workspace.snapshot()).toEqual(latest);
  });

  it.each([
    { assetId: "music" },
    { nodeId: "bed" },
    { assetId: "__proto__" },
    { durationSeconds: 0 },
    { durationSeconds: Infinity },
    { durationSeconds: NaN },
    { fromFrame: -1 },
    { fromFrame: 0.5 },
    { volume: 1.001 },
    { mimeType: "image/png" },
    { src: "https://example.test/test.mp3" },
    { src: "//other/audio.mp3" },
    { src: "blob:abc" },
    { src: "data:audio/mpeg;base64,AAA" },
    { src: "voice.mp3?expires=123" },
    { src: "media/../voice.mp3" },
    { src: "voice.mp3#fragment" },
    { text: "extra fields stay outside the Scene" },
  ])("rejects invalid or unbound input %j without partial edits", (change) => {
    const workspace = createSceneWorkspace(scene);
    const original = workspace.snapshot();
    expect(() => draftVoiceover(workspace, { ...clip, ...change })).toThrow();
    expect(workspace.snapshot()).toEqual(original);
  });
});
