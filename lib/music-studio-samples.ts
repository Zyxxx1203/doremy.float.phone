import type { StudioInstrument } from "@/lib/music-studio-engine";
type SampleEntry = { pitch: number; url: string };
const BASE = "https://cdn.jsdelivr.net/gh/nbrosowsky/tonejs-instruments@master/samples";
const pianoNotes = [["A1",33],["E2",40],["A2",45],["E3",52],["A3",57],["E4",64],["A4",69],["E5",76],["A5",81],["E6",88],["A6",93],["A7",105]] as const;
const guitarNotes = [["E2",40],["Fs2",42],["A2",45],["C3",48],["Fs3",54],["A3",57],["C4",60],["Fs4",66],["A4",69],["C5",72],["Fs5",78],["A5",81],["C6",84]] as const;
const violinNotes = [["G3",55],["C4",60],["E4",64],["G4",67],["C5",72],["E5",76],["G5",79],["C6",84],["E6",88],["C7",96]] as const;
const MAP: Partial<Record<StudioInstrument, SampleEntry[]>> = {
  piano: pianoNotes.map(([note,pitch])=>({pitch,url:`${BASE}/piano/${note}.mp3`})),
  guitar: guitarNotes.map(([note,pitch])=>({pitch,url:`${BASE}/guitar-electric/${note}.mp3`})),
  violin: violinNotes.map(([note,pitch])=>({pitch,url:`${BASE}/violin/${note}.mp3`})),
  drums: [
    { pitch: 36, url: "https://cdn.jsdelivr.net/gh/michaelwillis/tchimera-drum-kit@master/samples/kick/kick_prem_damp_a_01.wav" },
    { pitch: 38, url: "https://cdn.jsdelivr.net/gh/michaelwillis/tchimera-drum-kit@master/samples/snare/snare_supr64_a_01.wav" },
    { pitch: 42, url: "https://cdn.jsdelivr.net/gh/michaelwillis/tchimera-drum-kit@master/samples/cymbals/black_cortex_hihat_clo_bow_a_01.wav" },
  ],
};
const decoded = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();
const pending = new WeakMap<BaseAudioContext, Map<string, Promise<AudioBuffer | null>>>();
function nearest(entries: SampleEntry[], pitch: number): SampleEntry {
  return entries.reduce((best,item)=>Math.abs(item.pitch-pitch)<Math.abs(best.pitch-pitch)?item:best,entries[0]);
}
async function responseFor(url: string): Promise<ArrayBuffer> {
  const cache = typeof caches !== "undefined" ? await caches.open("float-music-samples-v1") : null;
  const cached = await cache?.match(url);
  if (cached) return cached.arrayBuffer();
  const response = await fetch(url, { cache: "force-cache" });
  if (!response.ok) throw new Error(`音源下载失败：${response.status}`);
  if (cache) await cache.put(url, response.clone()).catch(() => undefined);
  return response.arrayBuffer();
}
export function getCachedStudioSample(context: BaseAudioContext, instrument: StudioInstrument, pitch: number) {
  const entries=MAP[instrument]; if(!entries?.length)return null;
  const entry=nearest(entries,pitch), buffer=decoded.get(context)?.get(entry.url);
  return buffer?{buffer,rootPitch:entry.pitch}:null;
}
export async function loadStudioSample(context: BaseAudioContext, instrument: StudioInstrument, pitch: number) {
  const entries=MAP[instrument]; if(!entries?.length)return null;
  const entry=nearest(entries,pitch), ready=getCachedStudioSample(context,instrument,pitch);
  if(ready)return ready;
  let tasks=pending.get(context); if(!tasks){tasks=new Map();pending.set(context,tasks);}
  let task=tasks.get(entry.url);
  if(!task){
    task=(async()=>{const bytes=await responseFor(entry.url);const buffer=await context.decodeAudioData(bytes.slice(0));let map=decoded.get(context);if(!map){map=new Map();decoded.set(context,map);}map.set(entry.url,buffer);return buffer;})().catch(()=>null);
    tasks.set(entry.url,task);
  }
  const buffer=await task;return buffer?{buffer,rootPitch:entry.pitch}:null;
}
export async function preloadStudioInstrument(context: BaseAudioContext,instrument: StudioInstrument):Promise<void>{
  const entries=MAP[instrument];if(!entries?.length)return;
  const loaded = await Promise.all(entries.map(entry=>loadStudioSample(context,instrument,entry.pitch)));
  const failed = loaded.filter((sample) => !sample).length;
  if (failed) throw new Error(instrument + " 音源加载失败：" + failed + "/" + entries.length + " 个采样未能下载或解码，请检查网络后重试。");
}
