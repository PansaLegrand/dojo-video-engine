import {
  createPlayer,
  ChunkedWebAudioPreview,
} from "@dojo-video-engine/player";
import type { Scene } from "@dojo-video-engine/schema";

export async function previewVoiceover(scene: Scene): Promise<number> {
  const canvas = document.createElement("canvas");
  canvas.width = scene.width;
  canvas.height = scene.height;
  const context = canvas.getContext("2d");
  if (!context) throw Error("Canvas unavailable");
  const audio = new ChunkedWebAudioPreview();
  const player = await createPlayer({ scene, context, audio });
  try {
    await player.audioReady;
    await player.seek(6);
    player.play();
    const deadline = performance.now() + 5000;
    // A silent fallback can advance the video clock without scheduling audio.
    while (performance.now() < deadline) {
      if (player.error || audio.error) throw player.error ?? audio.error;
      const at = audio.position();
      if (at !== null && at >= 0.7 && player.currentFrame >= 20) return at;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw Error("The voiceover preview audio clock did not advance.");
  } finally {
    await player.disposeAsync();
  }
}
