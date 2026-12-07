import { z } from "zod";

const instrumentSchema = z.enum(["piano", "drums", "synth", "guitar", "violin"]);

const noteEventSchema = z.object({
  id: z.string().min(1).max(100),
  instrument: instrumentSchema,
  pitch: z.number().int().min(0).max(127),
  velocity: z.number().finite().min(0).max(1),
  startBeat: z.number().finite().min(0),
  durationBeats: z.number().finite().gt(0).max(256),
}).strict();

const trackSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(80),
  instrument: instrumentSchema,
  volume: z.number().finite().min(0).max(1),
  muted: z.boolean(),
  solo: z.boolean(),
  events: z.array(noteEventSchema).max(20_000),
}).strict();

const sectionSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(40),
  startBeat: z.number().finite().min(0),
  lengthBeats: z.number().finite().gt(0).max(1024),
}).strict();

const chordSchema = z.object({
  startBeat: z.number().finite().min(0),
  durationBeats: z.number().finite().gt(0).max(256),
  symbol: z.string().min(1).max(16),
}).strict();

const lyricLineSchema = z.object({
  startBeat: z.number().finite().min(0),
  text: z.string().min(1).max(300),
  sectionId: z.string().max(100).optional(),
}).strict();

/**
 * Canonical, model-safe representation of a complete song draft.
 * The model proposes structured musical data; deterministic code validates
 * it before the audio engine is allowed to schedule any notes.
 */
export const StudioCompositionDraftSchema = z.object({
  schemaVersion: z.literal(1),
  title: z.string().min(1).max(80),
  bpm: z.number().int().min(50).max(180),
  timeSignature: z.object({
    numerator: z.number().int().min(1).max(12),
    denominator: z.union([z.literal(2), z.literal(4), z.literal(8), z.literal(16)]),
  }).strict(),
  key: z.object({
    tonic: z.enum(["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]),
    mode: z.enum(["major", "minor"]),
  }).strict(),
  sections: z.array(sectionSchema).min(1).max(32),
  chords: z.array(chordSchema).max(512),
  lyrics: z.array(lyricLineSchema).max(2_000),
  tracks: z.array(trackSchema).min(1).max(16),
}).strict().superRefine((draft, ctx) => {
  const sectionIds = new Set<string>();
  for (let index = 0; index < draft.sections.length; index += 1) {
    const section = draft.sections[index];
    if (sectionIds.has(section.id)) {
      ctx.addIssue({ code: "custom", path: ["sections", index, "id"], message: "歌曲段落 ID 不能重复" });
    }
    sectionIds.add(section.id);
    if (index > 0 && section.startBeat < draft.sections[index - 1].startBeat) {
      ctx.addIssue({ code: "custom", path: ["sections", index, "startBeat"], message: "歌曲段落必须按起始拍排序" });
    }
  }

  const trackIds = new Set<string>();
  for (let trackIndex = 0; trackIndex < draft.tracks.length; trackIndex += 1) {
    const track = draft.tracks[trackIndex];
    if (trackIds.has(track.id)) {
      ctx.addIssue({ code: "custom", path: ["tracks", trackIndex, "id"], message: "音轨 ID 不能重复" });
    }
    trackIds.add(track.id);
    const eventIds = new Set<string>();
    for (let eventIndex = 0; eventIndex < track.events.length; eventIndex += 1) {
      const event = track.events[eventIndex];
      if (eventIds.has(event.id)) {
        ctx.addIssue({ code: "custom", path: ["tracks", trackIndex, "events", eventIndex, "id"], message: "同一音轨内的音符 ID 不能重复" });
      }
      eventIds.add(event.id);
    }
  }

  let maxBeat = 0;
  for (const section of draft.sections) maxBeat = Math.max(maxBeat, section.startBeat + section.lengthBeats);
  for (const chord of draft.chords) maxBeat = Math.max(maxBeat, chord.startBeat + chord.durationBeats);
  for (const track of draft.tracks) {
    for (const event of track.events) maxBeat = Math.max(maxBeat, event.startBeat + event.durationBeats);
  }
  for (let index = 0; index < draft.lyrics.length; index += 1) {
    const line = draft.lyrics[index];
    if (line.sectionId && !sectionIds.has(line.sectionId)) {
      ctx.addIssue({ code: "custom", path: ["lyrics", index, "sectionId"], message: "歌词引用了不存在的歌曲段落" });
    }
    if (line.startBeat > maxBeat && maxBeat > 0) {
      ctx.addIssue({ code: "custom", path: ["lyrics", index, "startBeat"], message: "歌词时间不能超出作品内容范围" });
    }
  }
});

export type StudioCompositionDraft = z.infer<typeof StudioCompositionDraftSchema>;

export function parseStudioCompositionDraft(input: unknown) {
  return StudioCompositionDraftSchema.safeParse(input);
}

export function createEmptyStudioCompositionDraft(): StudioCompositionDraft {
  return {
    schemaVersion: 1,
    title: "未命名作品",
    bpm: 96,
    timeSignature: { numerator: 4, denominator: 4 },
    key: { tonic: "C", mode: "major" },
    sections: [{ id: "section-1", name: "主歌", startBeat: 0, lengthBeats: 16 }],
    chords: [],
    lyrics: [],
    tracks: [{
      id: "track-piano",
      name: "钢琴",
      instrument: "piano",
      volume: 1,
      muted: false,
      solo: false,
      events: [],
    }],
  };
}
