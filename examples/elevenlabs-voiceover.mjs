/**
 * Server-side integration for one already-approved request. The trusted host
 * injects authenticated fetch and persists the measured audio. Keep these
 * capabilities outside Scene JSON and outside the browser.
 */
export async function synthesizeApprovedVoiceover(
  { voiceId, text },
  { authorizedFetch, saveAndProbe, signal = AbortSignal.timeout(60_000) },
) {
  if (typeof voiceId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(voiceId))
    throw new Error("Choose an ElevenLabs voice ID.");
  if (typeof text !== "string" || !text.trim() || text.length > 1000)
    throw new Error("Supply 1 to 1000 characters of approved narration.");
  if (
    typeof authorizedFetch !== "function" ||
    typeof saveAndProbe !== "function"
  )
    throw new Error("Provide both server callbacks before submitting speech.");

  signal.throwIfAborted();
  const response = await authorizedFetch(
    "https://api.elevenlabs.io/v1/text-to-speech/" +
      voiceId +
      "?output_format=mp3_44100_128",
    {
      method: "POST",
      redirect: "error",
      signal,
      headers: { "content-type": "application/json", accept: "audio/mpeg" },
      body: JSON.stringify({ text, model_id: "eleven_flash_v2_5" }),
    },
  );

  const maxBytes = 16 * 1024 * 1024;
  const type = response.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (
    response.status !== 200 ||
    !response.body ||
    type !== "audio/mpeg" ||
    Number(response.headers.get("content-length")) > maxBytes
  ) {
    await response.body?.cancel().catch(() => {});
    throw new Error("ElevenLabs returned an unexpected response.");
  }

  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error("Speech exceeds the audio limit.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!size) throw new Error("Empty speech response.");
  // Persist the approved result before trying to place it. A stale draft can
  // then be discarded and prepared again without submitting another request.
  const { assetId, src, durationSeconds } = await saveAndProbe(
    new Blob(chunks, { type }),
  );
  return { assetId, src, durationSeconds, mimeType: type };
}
