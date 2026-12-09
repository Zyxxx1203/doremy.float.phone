import type { StudioInstrument } from "@/lib/music-studio-engine";

type SampleRoot = { midi: number; file: string };

const SAMPLE_ROOTS: Partial<Record<StudioInstrument, SampleRoot[]>> = {
  piano: [
    { midi: 33, file: "A1" },
    { midi: 45, file: "A2" },
    { midi: 57, file: "A3" },
    { midi: 69, file: "A4" },
    { midi: 81, file: "A5" },
    { midi: 93, file: "A6" },
  ],
  guitar: [
    { midi: 42, file: "Fs2" },
    { midi: 54, file: "Fs3" },
    { midi: 57, file: "A3" },
    { midi: 60, file: "C4" },
    { midi: 66, file: "Fs4" },
    { midi: 69, file: "A4" },
    { midi: 72, file: "C5" },
  ],
  violin: [
    { midi: 57, file: "A3" },
    { midi: 60, file: "C4" },
    { midi: 64, file: "E4" },
    { midi: 69, file: "A4" },
    { midi: 72, file: "C5" },
    { midi: 76, file: "E5" },
    { midi: 81, file: "A5" },
    { midi: 84, file: "C6" },
  ],
};

const SAMPLE_BASES = [
  "https://cdn.jsdelivr.net/gh/nbrosowsky/tonejs-instruments@master/samples",
  "https://raw.githubusercontent.com/nbrosowsky/tonejs-instruments/master/samples",
];
const audioDataCache = new Map<string, Promise<ArrayBuffer>>();
const decodedCache = new WeakMap<BaseAudioContext, Map<string, Promise<AudioBuffer>>>();

export function getStudioSampleRoot(instrument: StudioInstrument, pitch: number): SampleRoot | null {
  const roots = SAMPLE_ROOTS[instrument];
  if (!roots?.length) return null;
  return roots.reduce((nearest, candidate) =>
    Math.abs(candidate.midi - pitch) < Math.abs(nearest.midi - pitch) ? candidate : nearest,
  );
}

function sampleUrl(instrument: StudioInstrument, root: SampleRoot): string {
  const folder = instrument === "guitar" ? "guitar-acoustic" : instrument;
  return `${SAMPLE_BASES[0]}/${folder}/${root.file}.mp3`;
}

export function getStudioSampleRoots(instrument: StudioInstrument): SampleRoot[] {
  return SAMPLE_ROOTS[instrument] ?? [];
}

export async function loadStudioSample(
  context: BaseAudioContext,
  instrument: StudioInstrument,
  pitch: number,
): Promise<{ buffer: AudioBuffer; rootMidi: number } | null> {
  const root = getStudioSampleRoot(instrument, pitch);
  if (!root) return null;
  const url = sampleUrl(instrument, root);
  let contextCache = decodedCache.get(context);
  if (!contextCache) {
    contextCache = new Map();
    decodedCache.set(context, contextCache);
  }
  let decoded = contextCache.get(url);
  if (!decoded) {
    let audioData = audioDataCache.get(url);
    if (!audioData) {
      audioData = (async () => {
        let lastError: unknown;
        for (const base of SAMPLE_BASES) {
          const sourceUrl = url.replace(SAMPLE_BASES[0], base);
          try {
            const response = await fetch(sourceUrl, { cache: "force-cache", signal: AbortSignal.timeout(12000) });
            if (!response.ok) throw new Error(`采样下载失败：${response.status}`);
            return await response.arrayBuffer();
          } catch (error) {
            lastError = error;
          }
        }
        throw lastError instanceof Error ? lastError : new Error("采样下载失败");
      })();
      audioDataCache.set(url, audioData);
    }
    decoded = audioData.then((data) => context.decodeAudioData(data.slice(0)));
    contextCache.set(url, decoded);
  }
  try {
    return { buffer: await decoded, rootMidi: root.midi };
  } catch {
    contextCache.delete(url);
    audioDataCache.delete(url);
    return null;
  }
}
