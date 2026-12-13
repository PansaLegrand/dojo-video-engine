import { z } from "zod/v3";
import type {
  SceneCommand,
  SceneWorkspace,
  WorkspaceDraft,
} from "@dojo-video-engine/commands";

const id = z.string().regex(/^[A-Za-z0-9][\w:.-]{0,190}$/);
const voiceover = z
  .object({
    expectedRevision: z.number().int().nonnegative().safe(),
    nodeId: id,
    assetId: id,
    // A durable same-origin media route or relative file. Keep provider
    // responses, bearer URLs, fragments, blobs and inline data out of Scenes.
    src: z
      .string()
      .max(2048)
      .regex(/^\/?[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/),
    mimeType: z
      .string()
      .max(127)
      .regex(/^audio\/[a-z0-9.+-]+$/),
    durationSeconds: z.number().finite().positive(),
    fromFrame: z.number().int().nonnegative().safe(),
    volume: z.number().finite().min(0).max(1).optional(),
  })
  .strict();

export type VoiceoverPlacement = z.input<typeof voiceover>;

/**
 * Prepare a reversible placement of host-owned audio. The host must verify the
 * source and measure its decoded duration before drafting. The candidate uses
 * the full clip, extending a short Scene in the same transaction. Committing
 * this draft, undoing or redoing it never invokes a provider.
 */
export function draftVoiceover(
  workspace: SceneWorkspace,
  placement: VoiceoverPlacement,
): WorkspaceDraft {
  const {
    expectedRevision,
    nodeId,
    assetId,
    src,
    mimeType,
    durationSeconds,
    fromFrame,
    volume,
  } = voiceover.parse(placement);
  const scene = workspace.read();
  if (Object.hasOwn(scene.assets, assetId))
    throw new Error("Voiceover asset ID already exists. Choose a fresh ID.");

  // Round partial frames up, avoiding an extra frame when an exact frame
  // boundary such as 7/100 seconds is represented just above the integer.
  const frames = durationSeconds * scene.fps;
  const whole = Math.floor(frames);
  const duration =
    whole / scene.fps === durationSeconds ? whole : Math.ceil(frames);
  const end = fromFrame + duration;
  const commands: SceneCommand[] = [];
  if (end > scene.duration) commands.push({ kind: "scene.set", duration: end });
  commands.push(
    {
      kind: "asset.set",
      asset: {
        id: assetId,
        type: "audio",
        src,
        metadata: { duration: durationSeconds, mimeType },
      },
    },
    {
      kind: "node.add",
      node: {
        type: "audio",
        id: nodeId,
        assetId,
        from: fromFrame,
        duration,
        volume: volume ?? 1,
      },
    },
  );
  return workspace.draft(commands, expectedRevision);
}
