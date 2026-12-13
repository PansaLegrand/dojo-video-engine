// Run from the workspace after pnpm build. No account, provider call or network media.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createSceneWorkspace,
  draftVoiceover,
} from "@dojo-video-engine/agent-tools";
import { chromium } from "playwright";
import { createServer } from "vite";
import { synthesizeApprovedVoiceover } from "../../examples/elevenlabs-voiceover.mjs";
import {
  measureTone,
  verifyTone,
} from "../../scripts/media-content-oracle.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));
const proof = join(root, "../../test-results/voiceover");
await mkdir(proof, { recursive: true });
const output = await mkdtemp(join(proof, "run-"));
const audioFile = join(output, "voice.mp3");
const ffmpeg = (...args) =>
  execFileSync("ffmpeg", ["-v", "error", "-nostdin", ...args], {
    timeout: 30000,
  });
function decode(file, channel = 0) {
  const bytes = ffmpeg(
    "-i",
    file,
    "-map",
    "0:a:0",
    "-af",
    "pan=mono|c0=c" + channel,
    "-ar",
    "48000",
    "-f",
    "f32le",
    "pipe:1",
  );
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
}

// Two distinguishable halves exercise exact placement, tail and volume.
const sample = ffmpeg(
  "-f",
  "lavfi",
  "-i",
  "aevalsrc=0.25*sin(2*PI*if(lt(t\\,0.5)\\,440\\,880)*t):s=44100:d=1",
  "-b:a",
  "128k",
  "-f",
  "mp3",
  "pipe:1",
);
const approved = { voiceId: "exampleVoice", text: "A short example." };
let requests = 0;
const workspace = createSceneWorkspace({
  schemaVersion: 1,
  width: 320,
  height: 180,
  duration: 60,
  fps: 30,
  nodes: [
    {
      type: "div",
      id: "background",
      style: { width: 320, height: 180, backgroundColor: "#345678" },
    },
  ],
});
const placement = {
  expectedRevision: workspace.revision,
  nodeId: "narration",
  fromFrame: 12,
  volume: 0.5,
};
const saved = await synthesizeApprovedVoiceover(approved, {
  async authorizedFetch(url, init) {
    requests++;
    assert.equal(
      url,
      "https://api.elevenlabs.io/v1/text-to-speech/exampleVoice?output_format=mp3_44100_128",
    );
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.deepEqual(JSON.parse(init.body), {
      text: approved.text,
      model_id: "eleven_flash_v2_5",
    });
    return new Response(sample, { headers: { "content-type": "audio/mpeg" } });
  },
  async saveAndProbe(blob) {
    assert.equal(blob.type, "audio/mpeg");
    await writeFile(audioFile, new Uint8Array(await blob.arrayBuffer()), {
      flag: "wx",
    });
    return {
      assetId: "audio1",
      src: "/voice.mp3",
      durationSeconds: decode(audioFile).length / 48000,
    };
  },
});

for (const request of [
  { ...approved, voiceId: "../unexpected" },
  { ...approved, text: "    " },
  { ...approved, text: "x".repeat(1001) },
]) {
  await assert.rejects(
    synthesizeApprovedVoiceover(request, {
      authorizedFetch: async () => {
        throw Error("Unexpected dispatch");
      },
      saveAndProbe: async () => {
        throw Error("Unexpected storage");
      },
    }),
    /Choose an ElevenLabs voice ID|Supply 1 to 1000/,
  );
}

for (const response of [
  new Response("upstream status", { status: 503 }),
  new Response("not audio"),
  new Response("", { headers: { "content-type": "audio/mpeg" } }),
  new Response(sample, {
    headers: { "content-type": "audio/mpeg", "content-length": "17000000" },
  }),
]) {
  let stored = false;
  await assert.rejects(
    synthesizeApprovedVoiceover(approved, {
      authorizedFetch: async () => response,
      saveAndProbe: async () => {
        stored = true;
      },
    }),
    /unexpected response|Empty speech/,
  );
  assert.equal(stored, false);
}

const draft = draftVoiceover(workspace, { ...saved, ...placement });
workspace.commit(draft);
workspace.undo();
workspace.redo();
assert.equal(requests, 1);
const scene = workspace.read();
assert.equal(JSON.stringify(scene).includes(approved.text), false);
assert.deepEqual(scene, draft.scene);
await writeFile(join(output, "scene.json"), JSON.stringify(scene, null, 2));
const server = await createServer({
  root,
  logLevel: "error",
  server: { host: "127.0.0.1", port: 0 },
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.route("**/voice.mp3", (route) =>
    route.fulfill({ path: audioFile, contentType: "audio/mpeg" }),
  );
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForFunction(
    () => typeof window.renderGoldenExportFile === "function",
  );
  const previewTime = await page.evaluate(async (scene) => {
    const { previewVoiceover } = await import("/src/voiceover-preview.ts");
    return previewVoiceover(scene);
  }, scene);
  const exported = await page.evaluate(
    (scene) => window.renderGoldenExportFile(scene),
    scene,
  );
  assert.equal(exported.totalFrames, 60);
  assert(exported.audioCodec);
  const movie = join(output, "output.mp4");
  await writeFile(movie, Buffer.from(exported.base64, "base64"));
  const source = decode(audioFile);
  // Compare each output channel to the original mono waveform. A stereo
  // downmix changes the apparent volume when both channels are identical.
  const channels = [0, 1].map((channel) => {
    const pcm = decode(movie, channel);
    const tones = [440, 880].map((frequency, index) => {
      const start = 0.1 + index * 0.5,
        end = 0.45 + index * 0.5;
      const amplitude =
        measureTone(source, 48000, start, end, frequency).rms * Math.SQRT2;
      return verifyTone(pcm, {
        start: start + 0.4,
        end: end + 0.4,
        frequency,
        amplitude: amplitude * 0.5,
      });
    });
    assert(measureTone(pcm, 48000, 0, 0.35, 440).rms < 0.001);
    assert(measureTone(pcm, 48000, 1.55, 1.95, 880).rms < 0.001);
    const onset = pcm.findIndex((v) => Math.abs(v) > 0.03);
    const expected = source.findIndex((v) => Math.abs(v) > 0.06) + 0.4 * 48000;
    assert(Math.abs(onset - expected) <= 48000 / 30);
    return { channel, onsetSeconds: onset / 48000, tones };
  });
  const report = {
    providerRequests: 0,
    browser: browser.version(),
    previewTime,
    frames: exported.totalFrames,
    audioCodec: exported.audioCodec,
    channels,
  };
  await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, ...report }));
} finally {
  await browser?.close();
  await server.close();
}
