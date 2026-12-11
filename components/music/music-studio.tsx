"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { MusicStudioEngine, STUDIO_INSTRUMENTS, STUDIO_DEFAULT_TONES, type StudioInstrument, type StudioNoteEvent } from "@/lib/music-studio-engine";
import { kvGet, kvSet, kvRemove } from "@/lib/kv-db";
import { renderStudioWav } from "@/lib/music-studio-audio-export";
import { exportStudioMidi } from "@/lib/music-studio-midi-export";
import { loadCharacters } from "@/lib/character-storage";
import { generateCharacterMusicDraft } from "@/lib/music-studio-ai";
import { generateSungSong, type SingingConfig } from "@/lib/music-studio-singing";
import { getHaimianVoiceInfo, submitHaimianCover, submitHaimianOriginal, getHaimianTask, getHaimianSongUrl, readHaimianTaskPayload, readHaimianSourceVid, type HaimianConfig } from "@/lib/music-studio-haimian";
import { parseHaimianTimedLyrics, extractHaimianReferenceItem } from "@/lib/music-studio-haimian-lyrics";

const PITCH_NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
const PITCH_RANGE = 24;
const BLACK_KEYS = new Set([1, 3, 6, 8, 10]);
const WHITE_KEY_COUNT = 14;
const DRUM_STEPS = [36, 38, 42];
const STEP_COUNT = 16;
type StudioView = "play" | "arrange" | "lyrics" | "character" | "vocal";
const EMPTY_DRUM_PATTERN = () => DRUM_STEPS.map(() => Array.from({ length: STEP_COUNT }, () => false));
const createTracks = () => STUDIO_INSTRUMENTS.map((item) => ({ id: item.id, name: item.name, instrument: item.id, events: [] as StudioNoteEvent[], muted: false, solo: false, volume: 100 }));

function buildCharacterVocalMood(character: { personality?: string; persona?: string }): string {
  const traits = [character.personality, character.persona].filter(Boolean).join(" ");
  const descriptors = [
    [/温柔|温和|柔和|体贴/, "warm restrained vocal tone"],
    [/活泼|开朗|阳光|热情/, "bright lively vocal delivery"],
    [/冷静|理性|沉稳|成熟/, "calm controlled phrasing"],
    [/内向|害羞|腼腆|安静/, "soft understated delivery"],
    [/傲娇|嘴硬/, "playful restrained expression"],
    [/忧郁|悲伤|敏感|孤独/, "subtle melancholic expression"],
    [/自信|强势|果断/, "confident focused delivery"],
    [/温暖|可靠|稳重/, "gentle steady vocal character"],
  ];
  const matched = descriptors.filter(([pattern]) => (pattern as RegExp).test(traits)).map(([, phrase]) => phrase as string);
  return [...new Set(matched)].slice(0, 3).join(", ") || "natural expressive vocal delivery";
}

export default function MusicStudio() {
  const engine = useMemo(() => new MusicStudioEngine(), []);
  const [instrument, setInstrument] = useState<StudioInstrument>("piano");
  const selectedTone = STUDIO_DEFAULT_TONES[instrument];
  const [bpm, setBpm] = useState(96);
  const [volume, setVolume] = useState(72);
  const [tracks, setTracks] = useState(createTracks);
  const [selectedTrackId, setSelectedTrackId] = useState<StudioInstrument>("piano");
  const events = tracks.find((track) => track.id === selectedTrackId)?.events ?? [];
  const setEvents = useCallback((updater: StudioNoteEvent[] | ((previous: StudioNoteEvent[]) => StudioNoteEvent[])) => {
    setTracks((previous) => previous.map((track) => track.id === selectedTrackId
      ? { ...track, events: typeof updater === "function" ? updater(track.events) : updater }
      : track));
  }, [selectedTrackId]);
  const [drumPattern, setDrumPattern] = useState<boolean[][]>(EMPTY_DRUM_PATTERN);
  const [recording, setRecording] = useState(false);
  const [countingIn, setCountingIn] = useState(false);
  const [metronome, setMetronome] = useState(true);
  const [countIn, setCountIn] = useState(true);
  const [octaveShift, setOctaveShift] = useState(0);
  const [beatPulse, setBeatPulse] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [ready, setReady] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState("点按琴键即可开始演奏");
  const [view, setView] = useState<StudioView>("play");
  const [songTitle, setSongTitle] = useState("未命名作品");
  const [lyrics, setLyrics] = useState("");
  const [creationPrompt, setCreationPrompt] = useState("");
  const [characters, setCharacters] = useState<ReturnType<typeof loadCharacters>>([]);
  const [selectedCharacterId, setSelectedCharacterId] = useState("");
  const [generatingCharacter, setGeneratingCharacter] = useState(false);
  const [creationNote, setCreationNote] = useState("选择一位角色，TA 就会根据自己的人设为你写歌词、作曲并编排五种乐器。");
  const [vocalPreviewUrl, setVocalPreviewUrl] = useState<string | null>(null);
  const [vocalFileName, setVocalFileName] = useState("");
  const [singingConfig, setSingingConfig] = useState<SingingConfig>({ apiKey: "", finetuneId: "", modelId: "music_v2_5", lengthMs: 120000 });
  const [singingStylePrompt, setSingingStylePrompt] = useState("warm expressive lead vocal, clear melodic phrasing, piano and gentle guitar accompaniment, emotionally nuanced pop arrangement");
  const [singing, setSinging] = useState(false);
  const [haimianConfig, setHaimianConfig] = useState<HaimianConfig>({ cookie: "", voiceId: "", itemId: "", referenceVid: "", referenceDuration: "" });
  const [haimianBusy, setHaimianBusy] = useState(false);
  const [haimianTaskId, setHaimianTaskId] = useState("");
  const [haimianTaskMode, setHaimianTaskMode] = useState<"cover" | "original">("cover");
  const [haimianTimedLyrics, setHaimianTimedLyrics] = useState("");
  const [haimianImportReceipt, setHaimianImportReceipt] = useState("");
  const [haimianPitchShift, setHaimianPitchShift] = useState("0");
  const [haimianStatus, setHaimianStatus] = useState("先填写 Cookie、角色音色 ID 和参考歌曲信息。");
  const projectInputRef = useRef<HTMLInputElement>(null);
  const startedAt = useRef(0);
  const activeKeys = useRef(new Map<number, string>());
  const activeNoteMeta = useRef(new Map<number, { id: string; instrument: StudioInstrument; trackId: StudioInstrument; recorded: boolean; startBeat: number }>());
  const recordingStarts = useRef(new Map<string, number>());
  const countInTimer = useRef<number | null>(null);
  const metronomeTimer = useRef<number | null>(null);
  const undoStack = useRef<Array<{ tracks: typeof tracks; drumPattern: boolean[][] }>>([]);
  const PITCHES = Array.from({ length: PITCH_RANGE }, (_, index) => 60 + octaveShift * 12 + index);
  const pushUndo = useCallback(() => {
    undoStack.current.push({ tracks, drumPattern: drumPattern.map((row) => [...row]) });
    if (undoStack.current.length > 30) undoStack.current.shift();
  }, [drumPattern, tracks]);
  const undoLast = () => {
    const previous = undoStack.current.pop();
    if (!previous) return;
    setTracks(previous.tracks);
    setDrumPattern(previous.drumPattern);
    setMessage("已撤销上一步演奏或编辑");
  };

  useEffect(() => {
    try {
      const raw = kvGet("music-studio-project-v1");
      if (raw) {
        const saved = JSON.parse(raw) as { instrument?: StudioInstrument; bpm?: number; events?: StudioNoteEvent[]; tracks?: Array<{ instrument: StudioInstrument; events: StudioNoteEvent[]; muted?: boolean; solo?: boolean; volume?: number }>; drumPattern?: boolean[][]; title?: string; lyrics?: string; creationPrompt?: string };
        if (saved.instrument && STUDIO_INSTRUMENTS.some((item) => item.id === saved.instrument)) { setInstrument(saved.instrument); setSelectedTrackId(saved.instrument); }
        if (Array.isArray(saved.tracks)) setTracks(createTracks().map((base) => {
          const stored = saved.tracks!.find((track) => track.instrument === base.instrument);
          return stored ? { ...base, events: Array.isArray(stored.events) ? stored.events : [], muted: Boolean(stored.muted), solo: Boolean(stored.solo), volume: Math.max(0, Math.min(100, stored.volume ?? 100)) } : base;
        }));
        else if (Array.isArray(saved.events)) setTracks(createTracks().map((track) => ({ ...track, events: saved.events!.filter((event) => event.instrument === track.instrument) })));
        if (typeof saved.bpm === "number") setBpm(Math.max(50, Math.min(180, saved.bpm)));
        if (typeof saved.title === "string") setSongTitle(saved.title);
        if (typeof saved.lyrics === "string") setLyrics(saved.lyrics);
        if (typeof saved.creationPrompt === "string") setCreationPrompt(saved.creationPrompt);

        if (Array.isArray(saved.drumPattern) && saved.drumPattern.length === 3) setDrumPattern(saved.drumPattern.map((row) => Array.from({ length: STEP_COUNT }, (_, index) => Boolean(row?.[index]))));
      }
    } catch { setMessage("上次作品读取失败，已为你打开空白工程"); }
    setLoaded(true);
  }, []);

  useEffect(() => {
    const refresh = () => {
      const next = loadCharacters();
      setCharacters(next);
      setSelectedCharacterId((current) => current && next.some((item) => item.id === current) ? current : next[0]?.id ?? "");
    };
    refresh();
    window.addEventListener("characters-updated", refresh);
    return () => window.removeEventListener("characters-updated", refresh);
  }, []);

  useEffect(() => {
    try {
      const raw = kvGet("music-studio-haimian-config-v1");
      if (raw) {
        const saved = JSON.parse(raw) as Partial<HaimianConfig>;
        setHaimianConfig((current) => ({ ...current, ...saved }));
      }
      const savedTaskId = kvGet("music-studio-haimian-task-v1");
      if (savedTaskId) setHaimianTaskId(savedTaskId);
      setHaimianTaskMode(kvGet("music-studio-haimian-task-mode-v1") === "original" ? "original" : "cover");
    } catch { /* keep defaults */ }
  }, []);

  useEffect(() => {
    try {
      const raw = kvGet("music-studio-singing-config-v1");
      if (raw) {
        const saved = JSON.parse(raw) as Partial<SingingConfig>;
        setSingingConfig((current) => ({ ...current, ...saved }));
      }
    } catch { /* keep defaults */ }
  }, []);

  useEffect(() => engine.setVolume(volume / 100), [engine, volume]);

  useEffect(() => {
    if (metronomeTimer.current !== null) window.clearInterval(metronomeTimer.current);
    metronomeTimer.current = null;
    if (!recording || !metronome) return;
    let beat = 0;
    metronomeTimer.current = window.setInterval(() => {
      engine.metronomeTick(beat % 4 === 0);
      setBeatPulse((beat % 4) + 1);
      beat += 1;
    }, 60000 / bpm);
    return () => {
      if (metronomeTimer.current !== null) window.clearInterval(metronomeTimer.current);
      metronomeTimer.current = null;
    };
  }, [bpm, engine, metronome, recording]);


  useEffect(() => () => {
    if (countInTimer.current !== null) window.clearTimeout(countInTimer.current);
    if (metronomeTimer.current !== null) window.clearInterval(metronomeTimer.current);
    engine.dispose();
  }, [engine]);
  useEffect(() => () => { if (vocalPreviewUrl) URL.revokeObjectURL(vocalPreviewUrl); }, [vocalPreviewUrl]);

  useEffect(() => {
    if (!loaded) return;
    kvSet("music-studio-project-v1", JSON.stringify({ instrument: selectedTrackId, bpm, tracks, drumPattern, title: songTitle, lyrics, creationPrompt }));
  }, [bpm, creationPrompt, drumPattern, instrument, lyrics, loaded, selectedTrackId, songTitle, tracks]);

  const ensureAudio = useCallback(async () => {
    try {
      await engine.unlock();
      setReady(true);
      setMessage("声音已就绪");
      return true;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "音频启动失败");
      return false;
    }
  }, [engine]);

  const noteOn = useCallback(async (pitch: number) => {
    if (playing || activeKeys.current.has(pitch)) return;
    const id = `take-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    activeKeys.current.set(pitch, id);
    if (!ready && !(await ensureAudio())) {
      if (activeKeys.current.get(pitch) === id) activeKeys.current.delete(pitch);
      return;
    }
    if (activeKeys.current.get(pitch) !== id) return;
    // WebView may have suspended the context while backgrounded; resume before
    // playing so the key is not silent after returning to the app.
    if (ready) {
      try { await engine.unlock(); } catch { /* keep playing; the error below handles failures */ }
    }
    const trackId = selectedTrackId;
    const startBeat = recording ? Math.round(((performance.now() - startedAt.current) / 1000) * bpm / 60 * 4) / 4 : 0;
    activeNoteMeta.current.set(pitch, { id, instrument, trackId, recorded: recording, startBeat });
    try {
      await engine.preloadNote(instrument, pitch);
    } catch (error) {
      activeKeys.current.delete(pitch);
      activeNoteMeta.current.delete(pitch);
      setMessage(error instanceof Error ? error.message : instrument + " 音源加载失败");
      return;
    }
    if (activeKeys.current.get(pitch) !== id) return;
    engine.play(instrument, pitch, 0.82, instrument === "violin" ? 1.2 : 0.34, id, undefined, selectedTone);
    if (recording) {
      pushUndo();
      recordingStarts.current.set(id, startBeat);
      setEvents((prev) => [...prev, { id, instrument, pitch, velocity: 0.82, startBeat, durationBeats: instrument === "drums" ? 0.25 : 0.125, tone: selectedTone }]);
    }
  }, [bpm, engine, ensureAudio, instrument, playing, ready, recording, selectedTrackId, selectedTone, setEvents, pushUndo]);

  const noteOff = useCallback((pitch: number) => {
    const meta = activeNoteMeta.current.get(pitch);
    const id = meta?.id ?? activeKeys.current.get(pitch);
    if (!id) return;
    if ((meta?.instrument ?? instrument) !== "drums") engine.stop(id);
    if (meta?.recorded) {
      const elapsed = Math.max(0, (performance.now() - startedAt.current) / 1000);
      const endBeat = elapsed * bpm / 60;
      const durationBeats = Math.max(0.125, Math.ceil((endBeat - meta.startBeat) * 4) / 4);
      setTracks((previous) => previous.map((track) => track.id === meta.trackId
        ? { ...track, events: track.events.map((event) => event.id === id ? { ...event, durationBeats } : event) }
        : track));
      recordingStarts.current.delete(id);
    }
    activeKeys.current.delete(pitch);
    activeNoteMeta.current.delete(pitch);
  }, [bpm, engine, instrument]);

  const startRecording = async () => {
    if (!(await ensureAudio())) return;
    engine.stopAll();
    activeKeys.current.clear();
    activeNoteMeta.current.clear();
    recordingStarts.current.clear();
    pushUndo();
    setTracks((previous) => previous.map((track) => track.id === selectedTrackId ? { ...track, events: [] } : track));
    setPlaying(false);
    const begin = () => {
      startedAt.current = performance.now();
      setRecording(true);
      setCountingIn(false);
      setMessage("正在录制 · 可以切换乐器继续录其他音轨");
    };
    if (countIn) {
      setCountingIn(true);
      setMessage("准备开始 · 4 拍倒数");
      let beat = 0;
      const tick = () => {
        engine.metronomeTick(beat % 4 === 0);
        setBeatPulse((beat % 4) + 1);
        beat += 1;
        if (beat < 4) countInTimer.current = window.setTimeout(tick, 60000 / bpm);
        else countInTimer.current = window.setTimeout(begin, 60000 / bpm);
      };
      tick();
    } else begin();
  };

  const stopRecording = () => {
    if (countInTimer.current !== null) window.clearTimeout(countInTimer.current);
    countInTimer.current = null;
    if (metronomeTimer.current !== null) window.clearInterval(metronomeTimer.current);
    metronomeTimer.current = null;
    setCountingIn(false);
    setRecording(false);
    for (const pitch of Array.from(activeKeys.current.keys())) noteOff(pitch);
    recordingStarts.current.clear();
    setMessage(events.length ? `已录下 ${events.length} 个音符` : "录制结束，还没有音符");
  };

  const playTake = async () => {
    const soloActive = tracks.some((track) => track.solo && !track.muted);
    const audibleTracks = tracks.filter((track) => !track.muted && track.volume > 0 && (!soloActive || track.solo));
    const drumTrack = tracks.find((track) => track.instrument === "drums");
    const drumsAudible = Boolean(drumTrack && !drumTrack.muted && drumTrack.volume > 0 && (!soloActive || drumTrack.solo));
    const patternEvents: StudioNoteEvent[] = drumsAudible ? drumPattern.flatMap((row, rowIndex) => row.flatMap((active, step) => active ? [{ id: `pattern-${rowIndex}-${step}`, instrument: "drums" as const, pitch: DRUM_STEPS[rowIndex], velocity: 0.78 * (drumTrack?.volume ?? 100) / 100, startBeat: step * 0.25, durationBeats: 0.18 }] : [])) : [];
    if (!audibleTracks.some((track) => track.events.length) && !patternEvents.length) return;
    if (!(await ensureAudio())) return;
    setRecording(false);
    if (metronomeTimer.current !== null) window.clearInterval(metronomeTimer.current);
    metronomeTimer.current = null;
    const mixedEvents = audibleTracks.flatMap((track) => track.events.map((event) => ({ ...event, velocity: event.velocity * track.volume / 100 })));
    const combinedEvents = [...mixedEvents, ...patternEvents];
    if (!combinedEvents.length) return;
    setPlaying(true);
    setMessage("正在播放你的作品");
    try {
      await engine.playSequence(combinedEvents, bpm, () => {
        setPlaying(false);
        setMessage("播放完成");
      });
    } catch (error) {
      // Sample downloads can fail or time out; never leave the play button stuck.
      setPlaying(false);
      setMessage(error instanceof Error ? `播放失败：${error.message}` : "播放失败，请检查网络后重试");
    }
  };


  const generateArrangementDraft = async () => {
    const character = characters.find((item) => item.id === selectedCharacterId);
    if (!character) {
      setCreationNote("先选择一位角色，TA 才能以自己的身份写歌。");
      return;
    }
    if (generatingCharacter) return;
    setGeneratingCharacter(true);
    setCreationNote(`${character.name} 正在构思旋律、歌词和乐器编排…`);
    try {
      const draft = await generateCharacterMusicDraft({ character, prompt: creationPrompt, existingLyrics: lyrics });
      pushUndo();
      const nextTracks = createTracks().map((base) => {
        const generated = draft.tracks.find((track) => track.instrument === base.instrument);
        return generated ? {
          ...base,
          events: generated.events.map((event) => ({ ...event, id: `ai-${Date.now()}-${event.id}` })),
          volume: Math.round(generated.volume * 100),
          muted: generated.muted,
          solo: generated.solo,
        } : base;
      });
      setTracks(nextTracks);
      setDrumPattern(EMPTY_DRUM_PATTERN());
      setBpm(draft.bpm);
      setSongTitle(draft.title);
      const lyricText = draft.sections.map((section) => {
        const lines = draft.lyrics.filter((line) => line.sectionId === section.id).map((line) => line.text);
        return lines.length ? `[${section.name}]\n${lines.join("\n")}` : "";
      }).filter(Boolean).join("\n\n") || draft.lyrics.map((line) => line.text).join("\n");
      setLyrics(lyricText);
      setSelectedTrackId("piano");
      setInstrument("piano");
      setCreationNote(`${character.name} 已完成《${draft.title}》：${draft.sections.map((section) => section.name).join(" / ")}，${draft.bpm} BPM，${draft.tracks.reduce((sum, track) => sum + track.events.length, 0)} 个音符。你可以试听、修改每条音轨，或继续完善歌词。`);
      setMessage(`已收到 ${character.name} 为你创作的歌曲`);
      setView("arrange");
    } catch (error) {
      setCreationNote(error instanceof Error ? error.message : "角色创作失败，请稍后重试。");
    } finally {
      setGeneratingCharacter(false);
    }
  };


  const copyHaimianCloneScript = async () => {
    const script = "今天天气很好，阳光从窗帘的缝隙里照进来，让整个房间都变得明亮。我准备收拾一下出门，沿着街边慢慢走到附近的咖啡馆，找一个靠窗的位置坐坐。想点一杯热拿铁，再选一块小蛋糕，一边看看路上的行人，一边整理最近的想法。";
    try {
      await navigator.clipboard.writeText(script);
      setHaimianStatus("克隆朗读台词已复制。请用 TTS 生成 22–27 秒、单人干声、无混响的音频。");
    } catch {
      setHaimianStatus("复制失败：请长按下方台词手动全选复制。");
    }
  };

  const saveHaimianConfig = () => {
    kvSet("music-studio-haimian-config-v1", JSON.stringify(haimianConfig));
    setHaimianStatus("海绵音乐配置已保存在这台设备的本机数据库中。");
  };

  const clearHaimianConfig = () => {
    kvRemove("music-studio-haimian-config-v1");
    kvRemove("music-studio-haimian-task-v1");
    setHaimianConfig({ cookie: "", voiceId: "", itemId: "", referenceVid: "", referenceDuration: "" });
    setHaimianTaskId("");
    setHaimianStatus("已清除本机保存的海绵音乐 Cookie 和配置。");
  };

  const testHaimianVoice = async () => {
    if (haimianBusy) return;
    setHaimianBusy(true);
    setHaimianStatus("正在检查音色状态…");
    try {
      const result = await getHaimianVoiceInfo(haimianConfig.cookie, haimianConfig.voiceId);
      const data = (result as { data?: { status?: number } }).data;
      const status = data?.status;
      setHaimianStatus(status === 2 ? "连接成功：这个音色已经训练完成，可以用于翻唱。" : status === 3 ? "Cookie 有效，但音色训练失败，请重新检查音色素材。" : "已连接海绵音乐，音色当前状态：" + (status ?? "未知") + "（2 表示训练完成）。");
    } catch (error) {
      setHaimianStatus(error instanceof Error ? error.message : "音色检查失败。");
    } finally {
      setHaimianBusy(false);
    }
  };

  const waitForHaimianSong = async (taskId: string, verifyReference = true): Promise<string> => {
    for (let attempt = 0; attempt < 36; attempt += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 10000));
      const response = await getHaimianTask(haimianConfig.cookie, taskId);
      const task = response.data ?? {};
      const payload = readHaimianTaskPayload(task);
      const vid = typeof payload.vid === "string" ? payload.vid : "";
      const progress = Number(payload.progress ?? 0);
      if (Number(task.status) === 3 || (vid && progress >= 100)) {
        if (!vid) throw new Error("任务已结束，但没有返回成品 vid。请在海绵音乐任务记录中检查。");
        const expectedSourceVid = verifyReference ? haimianConfig.referenceVid.trim() : "";
        const actualSourceVid = readHaimianSourceVid(task);
        if (expectedSourceVid && actualSourceVid && actualSourceVid !== expectedSourceVid) {
          throw new Error("海绵音乐返回的 source_vid 与你选择的参考歌曲不一致。为避免把错误版本当成角色翻唱，已停止获取成品；请检查 item_id / vid 后重试。");
        }
        if (expectedSourceVid && !actualSourceVid) {
          throw new Error("任务已完成，但海绵音乐响应没有 source_vid，无法确认是否使用了你选的参考歌曲。请到海绵音乐任务记录核对 source_vid；确认无误后再继续。");
        }
        return vid;
      }
      if ([4, 5].includes(Number(task.status))) {
        throw new Error("海绵音乐生成失败（任务状态 " + task.status + "）。请检查歌词、参考歌曲和 Prompt。");
      }
      setHaimianStatus("海绵音乐正在演唱… " + (progress ? progress + "%" : "处理中") + "（最多等待约 6 分钟）");
    }
    throw new Error("等待超时：任务尚未完成。任务 ID 已保留，可点击“继续检查任务”。");
  };

  const generateHaimianCover = async () => {
    const character = characters.find((item) => item.id === selectedCharacterId);
    if (!character) { setHaimianStatus("请先在角色创作页选择演唱角色。"); return; }
    if (haimianBusy) return;
    const timedLyrics = haimianTimedLyrics.trim() ? parseHaimianTimedLyrics(haimianTimedLyrics) : null;
    const submittedLyrics = timedLyrics?.lyrics || lyrics;
    if (timedLyrics?.warnings.some((warning) => warning.includes("混合了带时间戳"))) {
      setHaimianStatus("LRC 中混有带时间戳和不带时间戳的歌词，可能导致漏唱。请先补齐或清理这些行，再提交。");
      return;
    }
    const referenceDuration = haimianConfig.referenceDuration.trim() ? Number(haimianConfig.referenceDuration) : undefined;
    if (referenceDuration !== undefined && (!Number.isFinite(referenceDuration) || referenceDuration <= 0 || referenceDuration > 300)) {
      setHaimianStatus("参考歌曲时长必须大于 0 且不超过 300 秒。超过 5 分钟可能被海绵音乐静默切换成 AI 写歌。");
      return;
    }
    const pitchShift = Number(haimianPitchShift);
    if (/[㐀-鿿]/.test(singingStylePrompt)) {
      setHaimianStatus("按海绵音乐教程，唱法描述请使用英文音乐术语（例如 breathy、legato、dry vocal），避免中文描述触发内容审核。");
      return;
    }
    if (pitchShift > 0 && pitchShift < 5) {
      setHaimianStatus("教程实测 1–4 个半音容易造成段落错位。请设为不降调，或从 5 个半音以上开始对照。");
      return;
    }
    if (!haimianConfig.cookie.trim() || !haimianConfig.voiceId.trim() || !haimianConfig.itemId.trim() || !submittedLyrics.trim()) {
      setHaimianStatus("请填写 Cookie、角色音色 ID、参考歌曲 item_id，并准备好歌词。");
      return;
    }
    setHaimianBusy(true);
    setHaimianTaskId("");
    kvRemove("music-studio-haimian-task-v1");
    setHaimianStatus(character.name + " 正在向海绵音乐提交翻唱…");
    try {
      const prompt = [
        "改编翻唱，保持参考原曲的旋律、和弦、段落结构和节奏速度，不重新编曲。",
        "时间轴优先，保持原曲逐句的咬字速度、字密度、停顿和换气位置，不赶唱、不挤压唱句。",
        timedLyrics?.anchors.length ? "歌词时间锚点：" + timedLyrics.anchors.join("，") + "。这些时间只作定位，不要唱出时间或编号。" : "",
        pitchShift >= 5 ? "将整体调性降低" + pitchShift + "个半音，保持原曲节奏和每句时值不变。" : "不调整原曲音高。",
        "严格按照提供的歌词顺序演唱，不改词、不跳句、不加句。前奏、间奏、尾奏保持纯器乐，不要加入人声哼唱或即兴填充。",
        "演唱风格：" + (singingStylePrompt.trim() || "warm expressive lead vocal, breathy close-miked, legato phrasing, dry vocal") + "。",
        "角色声音气质：" + buildCharacterVocalMood(character) + ". Natural expressive singing, never read the lyrics aloud.",
      ].filter(Boolean).join("\n");
      const submitted = await submitHaimianCover({
        cookie: haimianConfig.cookie,
        voiceId: haimianConfig.voiceId,
        itemId: haimianConfig.itemId,
        referenceVid: haimianConfig.referenceVid,
        duration: haimianConfig.referenceDuration ? Number(haimianConfig.referenceDuration) : undefined,
        title: songTitle || (character.name + " 的歌"),
        lyrics: submittedLyrics,
        prompt,
      });
      const taskIdValue = submitted.data?.tasks?.[0]?.task_id || submitted.data?.task_id;
      const taskId = taskIdValue == null ? "" : String(taskIdValue);
      if (!taskId) throw new Error("海绵音乐没有返回 task_id，请检查 Cookie 和提交参数。");
      setHaimianTaskId(taskId);
      setHaimianTaskMode("cover");
      kvSet("music-studio-haimian-task-mode-v1", "cover");
      kvSet("music-studio-haimian-task-v1", taskId);
      setHaimianStatus("已提交任务 " + taskId + "，正在等待演唱生成…");
      const finishedVid = await waitForHaimianSong(taskId);
      setHaimianStatus("歌曲已生成，正在获取成品音频…");
      const audioUrl = await getHaimianSongUrl(haimianConfig.cookie, finishedVid);
      setVocalPreviewUrl(audioUrl);
      setVocalFileName((songTitle || character.name + "翻唱") + ".mp3");
      setHaimianStatus(character.name + " 已经唱好啦！可以直接试听或保存成品。");
    } catch (error) {
      setHaimianStatus(error instanceof Error ? error.message : "海绵音乐翻唱失败。");
    } finally {
      setHaimianBusy(false);
    }
  };

  const generateHaimianOriginal = async () => {
    const character = characters.find((item) => item.id === selectedCharacterId);
    if (!character) { setHaimianStatus("请先在角色创作页选择演唱角色。"); return; }
    if (haimianBusy) return;
    if (!haimianConfig.cookie.trim() || !haimianConfig.voiceId.trim() || !lyrics.trim()) {
      setHaimianStatus("原创模式需要 Cookie、已训练完成的角色 voice_id 和歌词；不需要参考歌曲 item_id。");
      return;
    }
    if (/[㐀-鿿]/.test(singingStylePrompt)) {
      setHaimianStatus("唱法描述请使用英文音乐术语，例如 warm、breathy、legato、dry vocal。");
      return;
    }
    setHaimianBusy(true);
    setHaimianTaskId("");
    kvRemove("music-studio-haimian-task-v1");
    setHaimianTaskMode("original");
    kvSet("music-studio-haimian-task-mode-v1", "original");
    setHaimianStatus("正在尝试海绵音乐原创写歌。当前使用无 source_item 的写歌路径；克隆音色能否用于原创仍需账号实测。");
    try {
      const prompt = [
        "Create a completely original full-length vocal song. Do not imitate or reproduce any existing song.",
        "Compose a memorable, singable piano-led main melody. Piano is the lead melodic instrument; violin is only a secondary countermelody and emotional accompaniment.",
        "Use a complete song structure with intro, verse, chorus, and outro. Keep the arrangement warm and coherent.",
        "Style and mood: " + (singingStylePrompt.trim() || "warm expressive pop, piano-led, gentle guitar, clear melodic vocal"),
        "Character vocal delivery: " + buildCharacterVocalMood(character) + ".",
        "Sing the supplied lyrics in order. Do not speak or read them aloud.",
      ].join("\n");
      const submitted = await submitHaimianOriginal({
        cookie: haimianConfig.cookie,
        voiceId: haimianConfig.voiceId,
        title: songTitle || (character.name + " 的原创歌曲"),
        lyrics,
        prompt,
      });
      const taskIdValue = submitted.data?.tasks?.[0]?.task_id || submitted.data?.task_id;
      const taskId = taskIdValue == null ? "" : String(taskIdValue);
      if (!taskId) throw new Error("海绵音乐没有返回 task_id。当前原创接口参数可能已变化，请检查海绵音乐任务记录。");
      setHaimianTaskId(taskId);
      kvSet("music-studio-haimian-task-v1", taskId);
      setHaimianStatus("原创任务已提交（" + taskId + "），正在等待生成…");
      const finishedVid = await waitForHaimianSong(taskId, false);
      setHaimianStatus("原创歌曲已生成，正在获取成品音频…");
      const audioUrl = await getHaimianSongUrl(haimianConfig.cookie, finishedVid);
      setVocalPreviewUrl(audioUrl);
      setVocalFileName((songTitle || character.name + "原创") + ".mp3");
      setHaimianStatus(character.name + " 的原创歌曲已生成，可以试听或保存。请试听确认实际演唱音色是否为所填克隆音色。");
    } catch (error) {
      setHaimianStatus(error instanceof Error ? error.message : "海绵音乐原创生成失败。");
    } finally {
      setHaimianBusy(false);
    }
  };

  const resumeHaimianTask = async () => {
    if (haimianBusy || !haimianTaskId || !haimianConfig.cookie.trim()) return;
    setHaimianBusy(true);
    setHaimianStatus("正在继续检查海绵音乐任务…");
    try {
      const vid = await waitForHaimianSong(haimianTaskId, haimianTaskMode === "cover");
      const audioUrl = await getHaimianSongUrl(haimianConfig.cookie, vid);
      setVocalPreviewUrl(audioUrl);
      setVocalFileName((songTitle || (haimianTaskMode === "original" ? "角色原创" : "角色翻唱")) + ".mp3");
      setHaimianStatus("歌曲已生成，可以试听或保存成品。");
    } catch (error) {
      setHaimianStatus(error instanceof Error ? error.message : "任务检查失败。");
    } finally {
      setHaimianBusy(false);
    }
  };

  const saveSingingConfig = () => {
    kvSet("music-studio-singing-config-v1", JSON.stringify(singingConfig));
    setMessage("歌声服务配置已保存在本机");
  };

  const generateSinging = async () => {
    const character = characters.find((item) => item.id === selectedCharacterId);
    if (!character) { setMessage("先在角色创作页选择演唱角色"); return; }
    if (!lyrics.trim()) { setMessage("先写好歌词，再让角色演唱"); return; }
    if (singing) return;
    setSinging(true);
    setMessage(`${character.name} 正在录制这首歌…`);
    try {
      const blob = await generateSungSong({
        config: singingConfig,
        title: songTitle,
        lyrics,
        characterName: character.name,
        characterPersona: [character.personality, character.persona].filter(Boolean).join("\\n"),
        stylePrompt: singingStylePrompt,
      });
      const url = URL.createObjectURL(blob);
      setVocalPreviewUrl(url);
      setVocalFileName(`${songTitle || "角色演唱"}.mp3`);
      setMessage(`${character.name} 已经唱好啦，可以试听或保存音频`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "歌声生成失败");
    } finally {
      setSinging(false);
    }
  };

  const exportProject = () => {
    const payload = { schemaVersion: 1, title: songTitle, bpm, timeSignature: { numerator: 4, denominator: 4 }, tracks, drumPattern, lyrics, creationPrompt, exportedAt: new Date().toISOString() };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${(songTitle || "music-project").replace(/[\\/:*?"<>|]/g, "_")}.music.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    setMessage("工程文件已导出");
  };

  const importProject = async (file: File) => {
    try {
      const parsed: unknown = JSON.parse(await file.text());
      if (!parsed || typeof parsed !== "object") throw new Error("工程文件格式不正确");
      const saved = parsed as { schemaVersion?: number; title?: string; bpm?: number; lyrics?: string; creationPrompt?: string; tracks?: Array<{ instrument?: StudioInstrument; events?: StudioNoteEvent[]; muted?: boolean; solo?: boolean; volume?: number }>; drumPattern?: boolean[][] };
      if (saved.schemaVersion !== 1 || !Array.isArray(saved.tracks)) throw new Error("这不是受支持的音乐工程文件");
      const nextTracks = createTracks().map((base) => {
        const source = saved.tracks!.find((track) => track.instrument === base.instrument);
        const validEvents = Array.isArray(source?.events) ? source.events.filter((event) => event && event.instrument === base.instrument && Number.isInteger(event.pitch) && event.pitch >= 0 && event.pitch <= 127 && Number.isFinite(event.startBeat) && event.startBeat >= 0 && Number.isFinite(event.durationBeats) && event.durationBeats > 0 && Number.isFinite(event.velocity) && event.velocity >= 0 && event.velocity <= 1).map((event) => ({ ...event, id: String(event.id || ("import-" + base.instrument + "-" + Math.random().toString(36).slice(2))) })) : [];
        return { ...base, events: validEvents, muted: Boolean(source?.muted), solo: Boolean(source?.solo), volume: Math.max(0, Math.min(100, Number(source?.volume ?? 100))) };
      });
      setTracks(nextTracks);
      if (Array.isArray(saved.drumPattern) && saved.drumPattern.length === 3) setDrumPattern(saved.drumPattern.map((row) => Array.from({ length: STEP_COUNT }, (_, index) => Boolean(row?.[index]))));
      else setDrumPattern(EMPTY_DRUM_PATTERN());
      if (typeof saved.title === "string") setSongTitle(saved.title.slice(0, 80));
      if (typeof saved.lyrics === "string") setLyrics(saved.lyrics);
      if (typeof saved.creationPrompt === "string") setCreationPrompt(saved.creationPrompt);
      if (typeof saved.bpm === "number") setBpm(Math.max(50, Math.min(180, saved.bpm)));
      setSelectedTrackId("piano"); setInstrument("piano"); setMessage("工程已导入并自动保存"); setView("arrange");
    } catch (error) { setMessage(error instanceof Error ? error.message : "工程导入失败"); }
    finally { if (projectInputRef.current) projectInputRef.current.value = ""; }
  };

  const exportMidi = () => {
    try {
      const blob = exportStudioMidi(tracks, drumPattern, bpm, songTitle);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${(songTitle || "music-project").replace(/[\\\\/:*?"<>|]/g, "_")}.mid`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      setMessage("MIDI 文件已导出，可用其他编曲软件继续编辑");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "MIDI 导出失败");
    }
  };

  const exportWav = async () => {
    try {
      setMessage("正在渲染 WAV 音频…");
      const blob = await renderStudioWav({ tracks, drumPattern, bpm, masterVolume: volume });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a"); anchor.href = url;
      anchor.download = (songTitle || "music-project").replace(/[\\/:*?"<>|]/g, "_") + ".wav";
      anchor.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      setMessage("WAV 混音导出完成");
    } catch (error) { setMessage(error instanceof Error ? error.message : "WAV 导出失败"); }
  };
  const totalNotes = tracks.reduce((sum, track) => sum + track.events.length, 0);
  const maxBeat = tracks.reduce((max, track) => track.events.reduce((trackMax, event) => Math.max(trackMax, event.startBeat + event.durationBeats), max), 16);

  const drumPads = [
    { pitch: 36, label: "底鼓", symbol: "●" },
    { pitch: 38, label: "军鼓", symbol: "◉" },
    { pitch: 42, label: "踩镲", symbol: "✳" },
  ];

  return (
    <section className="music-studio">
      <style>{`
        .music-studio{height:100%;overflow:auto;padding:18px 16px 150px;color:var(--c-text,#292735);background:linear-gradient(160deg,rgba(255,255,255,.9),rgba(246,239,248,.94))}
        .ms-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:18px}
        .ms-kicker{font-size:10px;letter-spacing:.2em;text-transform:uppercase;color:#a18aa8}
        .ms-title{font-size:23px;font-weight:750;margin:4px 0}
        .ms-sub{font-size:12px;color:#8b8491}
        .ms-status{font-size:11px;padding:7px 10px;border-radius:99px;background:#f0e8f3;color:#8b6d98;white-space:nowrap}
        .ms-panel{background:rgba(255,255,255,.8);border:1px solid rgba(166,145,174,.18);border-radius:18px;padding:14px;margin:12px 0;box-shadow:0 6px 22px rgba(74,52,83,.045)}
        .ms-label{font-size:12px;font-weight:700;margin-bottom:10px}
        .ms-instruments{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px}.ms-instrument:last-child{grid-column:auto;width:auto;justify-self:stretch}
        .ms-instrument{border:1px solid #e9e1ec;background:#fff;border-radius:15px;padding:7px 5px;color:#776d7d;font-size:11px;min-width:0;min-height:46px;display:flex;flex-direction:row;align-items:center;justify-content:center;gap:5px;box-shadow:0 3px 10px rgba(74,52,83,.035)}
        .ms-instrument[aria-pressed=true]{background:#f2e8f6;border-color:#c8afd2;color:#765783;font-weight:700}
        .ms-instrument span{display:block;font-size:17px;line-height:1.2;margin:0}.ms-tone-note{margin-top:12px;padding:10px 12px;border-radius:12px;background:#f7f1f8;color:#806b88;font-size:12px;line-height:1.5;text-align:center}
        .ms-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
        .ms-btn{border:0;border-radius:12px;padding:10px 14px;background:#eee7f1;color:#72567f;font-size:12px;font-weight:700}
        .ms-btn.primary{background:#8d6b9b;color:#fff}
        .ms-btn:disabled{opacity:.4}
        .ms-tempo{display:flex;align-items:center;gap:8px;margin-left:auto;font-size:12px;color:#777}
        .ms-tempo input{width:92px;accent-color:#9875a6}
        .ms-keys{position:relative;display:flex;gap:2px;height:132px;touch-action:pan-y;user-select:none}
        .ms-key{border:1px solid #e0d9e4;border-radius:0 0 9px 9px;background:linear-gradient(#fff 0%,#fff 88%,#f3eff5 100%);box-shadow:0 3px 0 #d8d0dc;color:#777;display:flex;align-items:flex-end;justify-content:center;padding:0 0 10px;font-size:9px;user-select:none;-webkit-user-select:none;touch-action:none}.ms-key.white{position:relative;z-index:1;flex:1;min-width:0}.ms-key.black{position:absolute;z-index:2;top:0;height:78px;width:5.4%;transform:translateX(-50%);border:1px solid #28232d;border-radius:0 0 6px 6px;background:linear-gradient(90deg,#29242e,#4b4550 55%,#211d25);box-shadow:0 3px 0 #17141a;color:#fff;padding-bottom:7px}.ms-key.black:active,.ms-key.black[data-down=true]{background:#80658d;box-shadow:0 1px 0 #594664;transform:translate(-50%,2px)}
        .ms-key:active,.ms-key[data-down=true]{background:#eadcf0;box-shadow:0 1px 0 #d1c0d8;transform:translateY(2px)}
        .ms-drums{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px}
        .ms-sequencer{display:grid;grid-template-columns:42px repeat(16,minmax(0,1fr));gap:4px;align-items:center;overflow-x:auto}
        .ms-step-label{font-size:10px;color:#827687;text-align:center}
        .ms-step{height:25px;min-width:0;border:1px solid #e5dce9;border-radius:6px;background:#f8f5f9;padding:0}
        .ms-step[data-active=true]{background:#9875a6;border-color:#876494;box-shadow:inset 0 0 0 1px rgba(255,255,255,.35)}
        .ms-pad{aspect-ratio:1.4;border:1px solid #e5d9e9;border-radius:18px;background:radial-gradient(circle at 35% 25%,#fff,#eee5f2);color:#856b90;font-size:14px;font-weight:700}
        .ms-pad span{display:block;font-size:20px;margin-bottom:3px}
        .ms-take{display:flex;align-items:center;justify-content:space-between;font-size:12px;color:#817989}
        .ms-take strong{color:#68566f}
        .ms-wave{display:flex;align-items:center;gap:3px;height:38px;margin-top:10px;overflow:hidden}
        .ms-wave i{display:block;flex:1;min-width:2px;border-radius:3px;background:#d6c3df;height:var(--h)}
        .ms-empty{font-size:12px;color:#aaa2ad;text-align:center;padding:15px 0}
        @media(max-width:360px){.ms-instruments{gap:8px}.ms-instrument{font-size:12px;padding:12px 6px;min-height:70px}.ms-keys{height:116px}.ms-key.black{height:68px}}
      `}</style>
      <div className="ms-head">
        <div><div className="ms-kicker">CREATE TOGETHER</div><div className="ms-title">音乐工作室</div><div className="ms-sub">先把脑海里的旋律，真正弹出来。</div></div>
        <div className="ms-status">{countingIn ? "♪ 准备倒数" : recording ? "● 正在录制" : playing ? "♫ 正在播放" : ready ? "音频就绪" : "待启动"}</div>
      </div>
      <div className="ms-panel" style={{ padding: 7 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(5,minmax(0,1fr))", gap: 4 }}>
          {([{ id: "play", label: "演奏" }, { id: "arrange", label: "编曲" }, { id: "lyrics", label: "歌词" }, { id: "character", label: "角色创作" }, { id: "vocal", label: "演唱" }] as const).map((item) => <button key={item.id} type="button" className="ms-btn" aria-pressed={view === item.id} onClick={() => setView(item.id)} style={{ padding: "10px 3px", background: view === item.id ? "#8d6b9b" : "#eee7f1", color: view === item.id ? "#fff" : "#72567f" }}>{item.label}</button>)}
        </div>
      </div>
      {view === "arrange" && <>
        <div className="ms-panel">
          <div className="ms-label">作品信息</div>
          <input value={songTitle} onChange={(event) => setSongTitle(event.target.value)} aria-label="作品名称" placeholder="给作品取个名字" style={{ width: "100%", border: "1px solid #e9e1ec", borderRadius: 11, padding: "11px 12px", color: "#62566b", background: "#fff", fontSize: 13 }} />
          <input ref={projectInputRef} type="file" accept=".json,.music.json,application/json" hidden onChange={(event) => { const file = event.target.files?.[0]; if (file) void importProject(file); }} />
          <div className="ms-toolbar" style={{ marginTop: 12 }}><button className="ms-btn" onClick={exportProject}>导出工程 JSON</button><button className="ms-btn" onClick={() => projectInputRef.current?.click()}>导入工程</button><button className="ms-btn primary" onClick={() => void exportWav()}>导出 WAV</button><button className="ms-btn" onClick={exportMidi}>导出 MIDI</button><label className="ms-tempo" style={{ marginLeft: 0 }}>速度 <input type="range" min="50" max="180" value={bpm} onChange={(event) => setBpm(Number(event.target.value))} />{bpm} BPM</label><span className="ms-tempo">{totalNotes} 个音符 · {Math.ceil(maxBeat / 4)} 小节</span></div>
        </div>
        <div className="ms-panel">
          <div className="ms-toolbar"><div className="ms-label" style={{ margin: 0, flex: 1 }}>多轨时间轴 · 点击音符块可删除</div><button className="ms-btn primary" onClick={() => { setView("play"); void playTake(); }}>▶ 试听编曲</button></div>
          <div style={{ display: "grid", gridTemplateColumns: "58px repeat(4,minmax(0,1fr))", gap: 4, marginBottom: 8 }}>{Array.from({ length: 4 }, (_, bar) => <React.Fragment key={bar}>{bar === 0 && <span className="ms-step-label">小节</span>}<span className="ms-step-label">{bar + 1}</span></React.Fragment>)}</div>
          {tracks.map((track) => <div key={track.id} style={{ display: "grid", gridTemplateColumns: "58px minmax(0,1fr)", gap: 7, alignItems: "center", borderTop: "1px solid #f0eaf2", padding: "9px 0" }}>
            <button className="ms-btn" onClick={() => { setSelectedTrackId(track.instrument); setInstrument(track.instrument); setView("play"); }} style={{ padding: "7px 4px", fontSize: 10 }}>{track.name}</button>
            <div style={{ position: "relative", minHeight: 34, borderRadius: 8, background: "repeating-linear-gradient(90deg,#f8f5f9 0, #f8f5f9 calc(25% - 1px),#e8e0eb calc(25% - 1px),#e8e0eb 25%)", overflow: "hidden" }}>
              {track.events.map((event) => <button key={event.id} title={`删除音符 ${event.pitch}`} onClick={() => setTracks((previous) => previous.map((item) => item.id === track.id ? { ...item, events: item.events.filter((note) => note.id !== event.id) } : item))} style={{ position: "absolute", left: `${event.startBeat / maxBeat * 100}%`, width: `${Math.max(1.5, event.durationBeats / maxBeat * 100)}%`, top: 6 + (event.pitch % 3) * 2, height: 19, border: 0, borderRadius: 5, background: track.instrument === "drums" ? "#d5b6a7" : track.instrument === "violin" ? "#c5b1d9" : "#9b7ba9", opacity: .9, padding: 0 }} />)}
              {!track.events.length && <span style={{ position: "absolute", left: 8, top: 10, fontSize: 9, color: "#b3a9b8" }}>空轨道</span>}
            </div>
          </div>)}
        </div>
        <div className="ms-panel"><div className="ms-label">混音台</div>{tracks.map((track) => <div key={track.id} style={{ display: "flex", alignItems: "center", gap: 7, padding: "6px 0", fontSize: 10 }}><span style={{ width: 45 }}>{track.name}</span><input aria-label={track.name + "音量"} type="range" min="0" max="100" value={track.volume} onChange={(event) => setTracks((previous) => previous.map((item) => item.id === track.id ? { ...item, volume: Number(event.target.value) } : item))} style={{ flex: 1, accentColor: "#9875a6" }} /><button className="ms-btn" onClick={() => setTracks((previous) => previous.map((item) => item.id === track.id ? { ...item, muted: !item.muted } : item))}>{track.muted ? "取消静音" : "静音"}</button></div>)}</div>
      </>}
      {view === "lyrics" && <div className="ms-panel">
        <div className="ms-label">歌词本 · 与作品一起自动保存</div>
        <input value={songTitle} onChange={(event) => setSongTitle(event.target.value)} placeholder="作品名称" style={{ width: "100%", border: "1px solid #e9e1ec", borderRadius: 11, padding: "11px 12px", color: "#62566b", background: "#fff", fontSize: 13, marginBottom: 10 }} />
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>{["主歌", "预副歌", "副歌", "桥段"].map((section) => <button key={section} className="ms-btn" onClick={() => setLyrics((previous) => previous ? previous + `\n\n[${section}]\n` : `[${section}]\n`)}>{section}</button>)}</div>
        <textarea value={lyrics} onChange={(event) => setLyrics(event.target.value)} placeholder={"[主歌]\n把想说的话写在这里……\n\n[副歌]\n让旋律替你表达。"} rows={13} style={{ width: "100%", resize: "vertical", border: "1px solid #e9e1ec", borderRadius: 13, padding: 13, color: "#62566b", background: "#fff", fontSize: 13, lineHeight: 1.8 }} />
        <div className="ms-sub" style={{ marginTop: 9 }}>已输入 {lyrics.length} 个字符 · 自动保存到当前工程</div>
      </div>}

      {view === "vocal" && <div className="ms-panel">
        <div className="ms-kicker">HAIMIAN MUSIC · VOCAL WORKSPACE</div>
        <div className="ms-title" style={{ fontSize: 20 }}>让 TA 用自己的声音唱出来</div>
        <div className="ms-sub" style={{ marginBottom: 14 }}>海绵音乐是首选演唱引擎。先把角色音色克隆到海绵音乐，再把参考歌曲导入海绵音乐，最后由 TA 的音色完成翻唱。Cookie 保存在当前设备；请求时会经过本站固定接口转发给海绵音乐，不写入服务器数据库或应用日志。</div>
        <div style={{ borderRadius: 14, padding: 13, background: "#f7f1f8", color: "#806b88", fontSize: 11, lineHeight: 1.75, marginBottom: 13 }}>
          <strong style={{ display: "block", fontSize: 12, marginBottom: 4 }}>第一步 · 克隆角色音色（只需每个角色做一次）</strong>
          <a href="https://www.haimian.com/create" target="_blank" rel="noreferrer" style={{ color: "#805b99", textDecoration: "underline" }}>打开海绵音乐创作页</a>，先在真实 Chrome / Edge 浏览器登录。按教程进入「选音色」→「新增音色」，必须选最后一张「朗读以下文字」台词卡（不要选默认《茉莉花》）。用 TTS 生成下方固定台词，建议 22–27 秒、单人、干声、无混响、无背景音乐；台词必须逐字一致。按教程完成录制/提交后，在音色状态为 2 时复制数字 voice_id。
          <div style={{ marginTop: 7, padding: 9, background: "#fff", borderRadius: 9, userSelect: "text" }}>今天天气很好，阳光从窗帘的缝隙里照进来，让整个房间都变得明亮。我准备收拾一下出门，沿着街边慢慢走到附近的咖啡馆，找一个靠窗的位置坐坐。想点一杯热拿铁，再选一块小蛋糕，一边看看路上的行人，一边整理最近的想法。</div>
          <button type="button" className="ms-btn" style={{ marginTop: 7 }} onClick={() => void copyHaimianCloneScript()}>复制固定朗读台词</button>
          <div style={{ marginTop: 7, color: "#8b7c91" }}>注意：教程中的音频注入依赖 Playwright 持久化浏览器上下文、addInitScript 和 AudioContext 解码补丁。普通手机网页无法访问海绵音乐页面的浏览器内部上下文，所以这里不伪装成一键自动克隆；当前先把台词、步骤和 voice_id 接入做顺。</div>
          <strong style={{ display: "block", fontSize: 12, margin: "11px 0 4px" }}>第二步 · 准备参考歌曲（每首歌上传一次）</strong>
          教程建议使用带清晰主唱的 MP3，320kbps 以上、时长不超过 5 分钟；不要使用 Live / Remix / 纯伴奏。到海绵音乐页面导入，不能手拼上传接口。如果使用工作室自己编的伴奏，目前需先将导出的 WAV 转成 MP3（工作室尚未内置转换器）。上传完成后可粘贴响应 JSON 自动提取 item_id / vid / duration；duration 应与本地文件时长一致。
        </div>
        <div className="ms-sub" style={{ marginBottom: 8 }}>Cookie 获取：用电脑 Chrome / Edge 登录海绵音乐 → F12 → Network → 点开任意海绵请求 → Request Headers → 复制完整 Cookie（不要截断或换行）。Cookie 属于登录凭证；本机 KV 未加密，请勿在公用设备保存，用完可点“清除凭证”。</div>
        <label className="ms-label" htmlFor="ms-haimian-cookie">海绵音乐 Cookie</label>
        <input id="ms-haimian-cookie" type="password" value={haimianConfig.cookie} onChange={(event) => setHaimianConfig((current) => ({ ...current, cookie: event.target.value }))} placeholder="粘贴完整 Cookie（仅你自己的海绵账号）" autoComplete="off" spellCheck={false} style={{ width: "100%", border: "1px solid #e9e1ec", borderRadius: 11, padding: 11, color: "#62566b", background: "#fff", fontSize: 11, marginBottom: 9 }} />
        <label className="ms-label" htmlFor="ms-haimian-voice">角色音色 voice_id（数字）</label>
        <input id="ms-haimian-voice" inputMode="numeric" value={haimianConfig.voiceId} onChange={(event) => setHaimianConfig((current) => ({ ...current, voiceId: event.target.value.replace(/[^0-9]/g, "") }))} placeholder="克隆完成后得到的数字 ID" style={{ width: "100%", border: "1px solid #e9e1ec", borderRadius: 11, padding: 11, color: "#62566b", background: "#fff", fontSize: 12, marginBottom: 9 }} />
        <div className="ms-label">参考歌曲信息</div>
        <div role="note" style={{ margin: "0 0 10px", padding: 10, borderRadius: 10, background: "#fff7e9", color: "#8a6738", fontSize: 11, lineHeight: 1.65 }}>这里必须填写海绵音乐页面导入的<strong>带清晰主唱人声的原曲</strong>。纯伴奏、工作室导出的五轨 MIDI/WAV，单纯转成 MP3 也不能当作有效翻唱参考；海绵会依照参考歌曲的旋律和人声轨翻唱。当前版本还不能把 TA 自己编的纯器乐工程自动变成歌声导唱。</div>
        <input inputMode="numeric" aria-label="参考歌曲 item_id" value={haimianConfig.itemId} onChange={(event) => setHaimianConfig((current) => ({ ...current, itemId: event.target.value.replace(/[^0-9]/g, "") }))} placeholder="item_id（必填）" style={{ width: "100%", border: "1px solid #e9e1ec", borderRadius: 11, padding: 11, color: "#62566b", background: "#fff", fontSize: 12, marginBottom: 8 }} />
        <details style={{ marginBottom: 9 }}>
          <summary style={{ color: "#806b88", fontSize: 11, cursor: "pointer" }}>不想手动抄字段？粘贴导入响应自动识别</summary>
          <textarea value={haimianImportReceipt} onChange={(event) => setHaimianImportReceipt(event.target.value)} rows={3} placeholder="粘贴海绵音乐上传完成后的 JSON 响应正文" style={{ width: "100%", border: "1px solid #e9e1ec", borderRadius: 10, padding: 10, color: "#62566b", background: "#fff", fontSize: 11, marginTop: 8 }} />
          <button className="ms-btn" style={{ marginTop: 7 }} onClick={() => {
            try {
              const item = extractHaimianReferenceItem(haimianImportReceipt);
              setHaimianConfig((current) => ({ ...current, itemId: item.itemId, referenceVid: item.vid, referenceDuration: item.duration }));
              setHaimianStatus("已识别参考歌曲信息，item_id / vid / duration 已自动填入。");
            } catch (error) { setHaimianStatus(error instanceof Error ? error.message : "无法识别导入记录。"); }
          }} disabled={!haimianImportReceipt.trim()}>自动识别并填入</button>
        </details>
        <input aria-label="参考歌曲 vid" value={haimianConfig.referenceVid} onChange={(event) => setHaimianConfig((current) => ({ ...current, referenceVid: event.target.value.trim() }))} placeholder="vid（建议填写）" style={{ width: "100%", border: "1px solid #e9e1ec", borderRadius: 11, padding: 11, color: "#62566b", background: "#fff", fontSize: 12, marginBottom: 8 }} />
        <input inputMode="decimal" aria-label="参考歌曲时长" value={haimianConfig.referenceDuration} onChange={(event) => setHaimianConfig((current) => ({ ...current, referenceDuration: event.target.value.replace(/[^0-9.]/g, "") }))} placeholder="duration 秒数（建议填写）" style={{ width: "100%", border: "1px solid #e9e1ec", borderRadius: 11, padding: 11, color: "#62566b", background: "#fff", fontSize: 12, marginBottom: 9 }} />
        <details style={{ margin: "10px 0", border: "1px solid #eee7f1", borderRadius: 12, padding: 11 }}>
          <summary style={{ color: "#806b88", fontSize: 12, cursor: "pointer" }}>高级：带时间戳歌词 / 歌词对齐</summary>
          <div className="ms-sub" style={{ margin: "8px 0" }}>可粘贴 LRC 歌词。提交时会自动去掉时间戳和作词/作曲等制作信息，并每 10 句生成一个定位锚点；留空则直接使用上面的歌词页内容。</div>
          <textarea aria-label="带时间戳歌词 LRC" value={haimianTimedLyrics} onChange={(event) => setHaimianTimedLyrics(event.target.value)} rows={6} placeholder={"[00:16.30]第一句歌词\n[00:20.10]第二句歌词"} style={{ width: "100%", border: "1px solid #e9e1ec", borderRadius: 10, padding: 10, color: "#62566b", background: "#fff", fontSize: 11, lineHeight: 1.6, marginBottom: 9 }} />
          {haimianTimedLyrics.trim() && (() => {
            const parsed = parseHaimianTimedLyrics(haimianTimedLyrics);
            return <div className="ms-sub" style={{ marginBottom: 9, padding: 9, borderRadius: 9, background: "#f8f4fa" }}>
              已识别 {parsed.timedLineCount} 句带时间戳歌词
              {parsed.anchors.length > 0 && <div style={{ marginTop: 4 }}>时间锚点：{parsed.anchors.join("；")}</div>}
              {parsed.warnings.map((warning) => <div key={warning} style={{ marginTop: 4, color: "#a36c35" }}>⚠ {warning}</div>)}
            </div>;
          })()}
          <label className="ms-label" htmlFor="ms-haimian-pitch">整体降调（半音）</label>
          <select id="ms-haimian-pitch" value={haimianPitchShift} onChange={(event) => setHaimianPitchShift(event.target.value)} style={{ width: "100%", border: "1px solid #e9e1ec", borderRadius: 10, padding: 10, color: "#62566b", background: "#fff", fontSize: 12 }}>
            <option value="0">不降调</option>{[5,6,7,8,9,10,11,12].map((value) => <option key={value} value={value}>降低 {value} 个半音</option>)}
          </select>
          <div className="ms-sub" style={{ marginTop: 7 }}>按教程经验，1–4 个半音容易造成对齐错位；降调没有通用答案，建议同一首歌分几版试听对照。</div>
        </details>
        <label className="ms-label" htmlFor="ms-haimian-style">角色演唱风格</label>
        <div className="ms-sub" style={{ marginBottom: 6 }}>唱法请用英文音乐术语，例如 breathy、close-miked、legato、dry vocal。角色性格会自动转换为中性的演唱气质，不会把整段角色设定直接塞进接口。</div>
        <textarea id="ms-haimian-style" value={singingStylePrompt} onChange={(event) => setSingingStylePrompt(event.target.value)} rows={3} style={{ width: "100%", border: "1px solid #e9e1ec", borderRadius: 11, padding: 11, color: "#62566b", background: "#fff", fontSize: 12, marginBottom: 9 }} />
        <div className="ms-toolbar" style={{ marginBottom: 10 }}>
          <button className="ms-btn" onClick={saveHaimianConfig}>保存海绵配置</button>
          <button className="ms-btn" onClick={() => void testHaimianVoice()} disabled={haimianBusy || !haimianConfig.cookie.trim() || !haimianConfig.voiceId.trim()}>检查音色</button>
          <button className="ms-btn" onClick={clearHaimianConfig}>清除凭证</button>
        </div>
        <button className="ms-btn primary" style={{ width: "100%", marginBottom: 10 }} onClick={() => void generateHaimianCover()} disabled={haimianBusy || !lyrics.trim()}>{haimianBusy ? "♫ 海绵音乐正在处理…" : "♫ 让 TA 用海绵音乐唱出来"}</button>
        <button className="ms-btn" style={{ width: "100%", marginBottom: 10 }} onClick={() => void generateHaimianOriginal()} disabled={haimianBusy || !lyrics.trim()}>✦ 尝试原创写歌并演唱</button>
        <div className="ms-sub" style={{ margin: "0 0 10px", padding: 9, borderRadius: 9, background: "#f7f1f8", lineHeight: 1.6 }}>原创模式不需要参考歌曲。当前根据教程中“缺少 source_item 即进入写歌路径”的线索接入；海绵没有公开 API 文档，克隆 voice_id 是否能用于原创尚未验证。首次建议用少量积分测试。</div>
        {haimianTaskId && <button className="ms-btn" style={{ width: "100%", marginBottom: 10 }} onClick={() => void resumeHaimianTask()} disabled={haimianBusy}>继续检查上次任务</button>}
        <div style={{ borderRadius: 11, padding: 11, background: "#f7f1f8", color: "#806b88", fontSize: 11, lineHeight: 1.7, whiteSpace: "pre-wrap" }}>{haimianStatus}{haimianTaskId ? "\n任务 ID：" + haimianTaskId : ""}</div>
        <div className="ms-label" style={{ marginTop: 14 }}>当前歌词</div>
        <div style={{ whiteSpace: "pre-wrap", minHeight: 70, maxHeight: 160, overflow: "auto", border: "1px solid #e9e1ec", borderRadius: 12, padding: 12, color: "#76697e", fontSize: 12, lineHeight: 1.8 }}>{lyrics || "还没有歌词。先去歌词页写下主歌和副歌，之后可以在这里演唱。"}</div>
        {vocalPreviewUrl && <div style={{ marginTop: 12 }}><div className="ms-sub" style={{ marginBottom: 7 }}>{vocalFileName}</div><audio controls src={vocalPreviewUrl} style={{ width: "100%" }} /><a className="ms-btn" href={vocalPreviewUrl} download={vocalFileName} target="_blank" rel="noreferrer" style={{ display: "inline-flex", marginTop: 9, textDecoration: "none" }}>试听 / 保存海绵成品</a></div>}
        <details style={{ marginTop: 16, borderTop: "1px solid #eee7f1", paddingTop: 12 }}>
          <summary style={{ color: "#8b7c91", fontSize: 12, cursor: "pointer" }}>其他歌声服务（备用）</summary>
          <div style={{ marginTop: 12, borderRadius: 12, padding: 11, background: "#faf8fb", color: "#8b7c91", fontSize: 11, lineHeight: 1.65 }}>ElevenLabs 仅作为备用方案，不会替代海绵音乐的角色音色。普通 TTS voice_id 与海绵音乐 voice_id 不通用。</div>
          <label className="ms-label" htmlFor="ms-singing-key" style={{ marginTop: 10 }}>ElevenLabs API Key</label>
          <input id="ms-singing-key" type="password" autoComplete="off" value={singingConfig.apiKey} onChange={(event) => setSingingConfig((current) => ({ ...current, apiKey: event.target.value }))} placeholder="备用服务 API Key" style={{ width: "100%", border: "1px solid #e9e1ec", borderRadius: 11, padding: "11px 12px", color: "#62566b", background: "#fff", fontSize: 12, marginBottom: 9 }} />
          <label className="ms-label" htmlFor="ms-singing-finetune">Music Finetune ID（可选）</label>
          <input id="ms-singing-finetune" value={singingConfig.finetuneId} onChange={(event) => setSingingConfig((current) => ({ ...current, finetuneId: event.target.value }))} placeholder="备用服务音色 ID" style={{ width: "100%", border: "1px solid #e9e1ec", borderRadius: 11, padding: "11px 12px", color: "#62566b", background: "#fff", fontSize: 12, marginBottom: 9 }} />
          <label className="ms-label" htmlFor="ms-singing-style-fallback">备用服务模型</label>
          <select value={singingConfig.modelId} onChange={(event) => setSingingConfig((current) => ({ ...current, modelId: event.target.value as SingingConfig["modelId"] }))}><option value="music_v2_5">Music v2.5</option><option value="music_v2">Music v2</option><option value="music_v1">Music v1</option></select>
          <div className="ms-toolbar" style={{ marginTop: 10 }}><button className="ms-btn" onClick={() => { kvSet("music-studio-singing-config-v1", JSON.stringify(singingConfig)); setMessage("备用歌声服务配置已保存"); }}>保存备用设置</button><button className="ms-btn" onClick={() => void generateSinging()} disabled={singing || !singingConfig.apiKey.trim() || !lyrics.trim()}>{singing ? "生成中…" : "使用备用服务生成"}</button></div>
        </details>
        <div className="ms-toolbar" style={{ marginTop: 14 }}><button className="ms-btn" onClick={() => setView("lyrics")}>编辑歌词</button><button className="ms-btn" onClick={() => setView("arrange")}>返回编曲</button></div>
      </div>}
      {view === "character" && <div className="ms-panel">
        <div className="ms-kicker">WRITE A SONG WITH YOUR CHARACTER</div>
        <div className="ms-title" style={{ fontSize: 20 }}>把灵感交给 TA</div>
        <div className="ms-sub" style={{ marginBottom: 13 }}>选一位角色，把灵感交给 TA。TA 会结合自己的人设创作歌词、旋律和五种乐器的编曲，再交给你试听和修改。</div>
        <label className="ms-label" htmlFor="ms-character-select">让谁来创作？</label>
        <select id="ms-character-select" value={selectedCharacterId} onChange={(event) => setSelectedCharacterId(event.target.value)} disabled={generatingCharacter} style={{ width: "100%", border: "1px solid #e9e1ec", borderRadius: 11, padding: "11px 12px", color: "#62566b", background: "#fff", fontSize: 13, marginBottom: 10 }}>
          {characters.length ? characters.map((character) => <option key={character.id} value={character.id}>{character.name}</option>) : <option value="">还没有创建角色</option>}
        </select>
        <textarea value={creationPrompt} onChange={(event) => setCreationPrompt(event.target.value)} placeholder="例如：写一首像深夜散步一样温柔的歌，关于终于见到重要的人……" rows={5} style={{ width: "100%", resize: "vertical", border: "1px solid #e9e1ec", borderRadius: 13, padding: 13, color: "#62566b", background: "#fff", fontSize: 13, lineHeight: 1.7 }} />
        <button className="ms-btn primary" style={{ width: "100%", marginTop: 12 }} onClick={() => void generateArrangementDraft()} disabled={generatingCharacter || !characters.length}>{generatingCharacter ? "♫ TA 正在创作…" : "✦ 让 TA 为我写歌并编曲"}</button>
        <div style={{ marginTop: 12, padding: 12, borderRadius: 12, background: "#f7f1f8", color: "#806b88", fontSize: 11, lineHeight: 1.7 }}>{creationNote}</div>
        <div className="ms-toolbar" style={{ marginTop: 12 }}><button className="ms-btn" onClick={() => setView("lyrics")}>去写歌词</button><button className="ms-btn" onClick={() => setView("arrange")}>查看时间轴</button><button className="ms-btn" onClick={() => setView("play")}>去演奏</button></div>
      </div>}

      {view === "play" && <>
      <div className="ms-panel">
        <div className="ms-label">选择乐器</div>
        <div className="ms-instruments">
          {STUDIO_INSTRUMENTS.map((item, index) => (
            <button key={item.id} type="button" className="ms-instrument" aria-pressed={instrument === item.id} onClick={() => { setInstrument(item.id); setSelectedTrackId(item.id); void ensureAudio().then(async (ok) => { if (!ok) return; setMessage("正在加载" + item.name + "音源…"); try { await engine.preloadInstrument(item.id); setMessage(item.name + "音源加载完成"); } catch (error) { setMessage(error instanceof Error ? error.message : item.name + "音源加载失败"); } }); }}>
              <span>{["🎹", "🥁", "🎛️", "🎸", "🎻"][index]}</span>{item.name}
            </button>
          ))}
        </div>
        <div className="ms-tone-note">每种乐器保留一款经典音色 · {STUDIO_INSTRUMENTS.find((item) => item.id === instrument)?.description}</div>
      </div>

      <div className="ms-panel">
        <div className="ms-toolbar">
          {!recording && !countingIn ? <button type="button" className="ms-btn primary" onClick={startRecording}>● 录制</button> : <button type="button" className="ms-btn primary" onClick={stopRecording}>{countingIn ? "取消倒数" : "■ 结束录制"}</button>}
          <button type="button" className="ms-btn" onClick={undoLast} disabled={!undoStack.current.length || recording || countingIn}>撤销</button>
          <button type="button" className="ms-btn" aria-pressed={metronome} onClick={() => setMetronome((value) => !value)}>{metronome ? "节拍器开" : "节拍器关"}</button>
          <button type="button" className="ms-btn" aria-pressed={countIn} onClick={() => setCountIn((value) => !value)}>{countIn ? "4拍倒数开" : "4拍倒数关"}</button>
          <span className="ms-step-label" aria-live="polite">{countingIn ? "准备：" : recording ? "节拍：" : " "} {beatPulse || ""}</span>
          <button type="button" className="ms-btn" disabled={!tracks.some((track) => track.events.length && !track.muted) && !drumPattern.some((row) => row.some(Boolean)) || recording || playing} onClick={playTake}>▶ 回放</button>
          <button type="button" className="ms-btn" disabled={!tracks.some((track) => track.events.length) && !drumPattern.some((row) => row.some(Boolean)) || recording || playing} onClick={() => { pushUndo(); setTracks((prev) => prev.map((track) => ({ ...track, events: [] }))); setDrumPattern(EMPTY_DRUM_PATTERN()); setMessage("已清空全部音轨"); }}>清空</button>
          <label className="ms-tempo">速度 <input type="range" min="50" max="180" value={bpm} disabled={recording || playing} onChange={(e) => setBpm(Number(e.target.value))} />{bpm}</label>
          <label className="ms-tempo">音量 <input type="range" min="0" max="100" value={volume} onChange={(e) => setVolume(Number(e.target.value))} />{volume}%</label>
        </div>
      </div>

      <div className="ms-panel">
        <div className="ms-label">音轨混音台</div>
        {tracks.map((track) => <div key={track.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 0", borderBottom: "1px solid #f0eaf2", fontSize: 11 }}>
          <button type="button" className="ms-btn" onClick={() => { setInstrument(track.instrument); setSelectedTrackId(track.instrument); }} style={{ padding: "7px 9px", minWidth: 58, background: selectedTrackId === track.id ? "#8d6b9b" : "#eee7f1", color: selectedTrackId === track.id ? "#fff" : "#72567f" }}>{track.name}</button>
          <span style={{ color: "#96899b", whiteSpace: "nowrap" }}>{track.events.length}音符</span>
          <label style={{ display: "flex", alignItems: "center", gap: 4, flex: 1, color: "#817989" }}>音量<input aria-label={track.name + "音量"} type="range" min="0" max="100" value={track.volume} onChange={(e) => setTracks((prev) => prev.map((item) => item.id === track.id ? { ...item, volume: Number(e.target.value) } : item))} style={{ width: "100%", accentColor: "#9875a6" }} /></label>
          <button type="button" className="ms-btn" aria-pressed={track.solo} onClick={() => setTracks((prev) => prev.map((item) => item.id === track.id ? { ...item, solo: !item.solo } : item))} style={{ padding: "7px 8px", background: track.solo ? "#f5e9ce" : "#eee7f1", color: track.solo ? "#956c24" : "#72567f" }}>独奏</button>
          <button type="button" className="ms-btn" aria-pressed={track.muted} onClick={() => setTracks((prev) => prev.map((item) => item.id === track.id ? { ...item, muted: !item.muted } : item))} style={{ padding: "7px 8px", background: track.muted ? "#f7e6e8" : "#eee7f1", color: track.muted ? "#a45f68" : "#72567f" }}>{track.muted ? "已静音" : "静音"}</button>
        </div>)}
      </div>

      <div className="ms-panel">
        <div className="ms-toolbar" style={{ marginBottom: 10 }}>
          <div className="ms-label" style={{ margin: 0, flex: 1 }}>{instrument === "drums" ? "敲击鼓垫" : "触屏键盘"} · {instrument === "violin" ? "按住音符感受延音" : "支持多指同时演奏"}</div>
          {instrument !== "drums" && <><button type="button" className="ms-btn" disabled={octaveShift <= -2} onClick={() => setOctaveShift((value) => Math.max(-2, value - 1))}>低八度</button><span className="ms-step-label">{octaveShift > 0 ? "+" : ""}{octaveShift} 八度</span><button type="button" className="ms-btn" disabled={octaveShift >= 2} onClick={() => setOctaveShift((value) => Math.min(2, value + 1))}>高八度</button></>}
        </div>
        {instrument === "drums" ? (
          <div className="ms-drums">
            {drumPads.map((pad) => <button key={pad.pitch} type="button" className="ms-pad" onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); void noteOn(pad.pitch); }} onPointerUp={() => noteOff(pad.pitch)} onLostPointerCapture={() => noteOff(pad.pitch)} onPointerCancel={() => noteOff(pad.pitch)}><span>{pad.symbol}</span>{pad.label}</button>)}
          </div>
        ) : (instrument === "guitar" || instrument === "violin") ? (
          <div style={{ display: "grid", gap: 9 }}>
            {(instrument === "guitar" ? [{ name: "E", pitch: 40 }, { name: "A", pitch: 45 }, { name: "D", pitch: 50 }, { name: "G", pitch: 55 }, { name: "B", pitch: 59 }, { name: "高E", pitch: 64 }] : [{ name: "G", pitch: 55 }, { name: "D", pitch: 62 }, { name: "A", pitch: 69 }, { name: "E", pitch: 76 }]).map((string) => (
              <div key={string.pitch} style={{ display: "grid", gridTemplateColumns: "26px repeat(7,minmax(0,1fr))", gap: 4, alignItems: "center" }}>
                <span style={{ fontSize: 11, color: "#806b88", textAlign: "center" }}>{string.name}</span>
                {[0, 1, 2, 3, 4, 5, 6].map((fret) => {
                  const pitch = string.pitch + fret;
                  return <button key={fret} type="button" aria-label={string.name + "弦 " + (fret === 0 ? "空弦" : fret + "品")} onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); void noteOn(pitch); }} onPointerUp={() => noteOff(pitch)} onLostPointerCapture={() => noteOff(pitch)} onPointerCancel={() => noteOff(pitch)} style={{ height: 40, border: "1px solid #e4dbe8", borderRadius: 8, background: "linear-gradient(#fff,#f1eaf4)", color: "#796781", fontSize: 10, touchAction: "none" }}>{fret === 0 ? "空" : fret}</button>;
                })}
              </div>
            ))}
          </div>
        ) : (
          <div className="ms-keys">
            {PITCHES.map((pitch) => {
              const semitone = pitch % 12;
              const black = BLACK_KEYS.has(semitone);
              const whiteIndex = PITCHES.slice(0, PITCHES.indexOf(pitch)).filter((value) => !BLACK_KEYS.has(value % 12)).length;
              const left = black ? `${(whiteIndex / WHITE_KEY_COUNT) * 100}%` : undefined;
              return (
                <button
                  key={pitch}
                  type="button"
                  className={`ms-key ${black ? "black" : "white"}`}
                  style={black ? { left } : undefined}
                  data-down={activeKeys.current.has(pitch)}
                  aria-label={`${PITCH_NAMES[semitone]} ${Math.floor(pitch / 12) - 1}`}
                  onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); void noteOn(pitch); }}
                  onPointerUp={() => noteOff(pitch)}
                  onLostPointerCapture={() => noteOff(pitch)}
                  onPointerCancel={() => noteOff(pitch)}
                >
                  {!black ? PITCH_NAMES[semitone] : ""}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {instrument === "drums" && (
        <div className="ms-panel">
          <div className="ms-label">鼓机 · 16 步节奏编排</div>
          <div className="ms-sequencer">
            <span className="ms-step-label">音轨</span>
            {Array.from({ length: STEP_COUNT }, (_, step) => <span key={step} className="ms-step-label">{step + 1}</span>)}
            {DRUM_STEPS.map((pitch, row) => (
              <React.Fragment key={pitch}>
                <span className="ms-step-label">{["底鼓", "军鼓", "踩镲"][row]}</span>
                {drumPattern[row].map((active, step) => (
                  <button key={step} type="button" className="ms-step" data-active={active} aria-label={`${["底鼓", "军鼓", "踩镲"][row]}第 ${step + 1} 步`} aria-pressed={active} onClick={() => { pushUndo(); setDrumPattern((prev) => prev.map((line, lineIndex) => lineIndex === row ? line.map((value, index) => index === step ? !value : value) : line)); }} />
                ))}
              </React.Fragment>
            ))}
          </div>
        </div>
      )}

      <div className="ms-panel">
        <div className="ms-take"><span>本段演奏 · 自动保存</span><strong>{tracks.reduce((sum, track) => sum + track.events.length, 0)} 个音符事件</strong></div>
        <div className="ms-wave" aria-label={`已录制 ${events.length} 个音符`}>
          {events.length ? events.slice(-72).map((event) => <i key={event.id} style={{ "--h": `${Math.max(5, Math.min(34, 7 + (event.pitch % 12) * 2.2))}px` } as CSSProperties} />) : <div className="ms-empty">录制后，这里会出现你的旋律轨迹</div>}
        </div>
      </div>
      <div className="ms-sub" role="status" aria-live="polite">{message}</div>
      </>}
    </section>
  );
}
