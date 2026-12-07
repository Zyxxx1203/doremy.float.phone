"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { MusicStudioEngine, STUDIO_INSTRUMENTS, type StudioInstrument, type StudioNoteEvent } from "@/lib/music-studio-engine";
import { kvGet, kvSet } from "@/lib/kv-db";

const PITCH_NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
const PITCHES = Array.from({ length: 24 }, (_, index) => 60 + index);
const BLACK_KEYS = new Set([1, 3, 6, 8, 10]);
const WHITE_KEY_COUNT = 14;
const DRUM_STEPS = [36, 38, 42];
const STEP_COUNT = 16;
const EMPTY_DRUM_PATTERN = () => DRUM_STEPS.map(() => Array.from({ length: STEP_COUNT }, () => false));
const createTracks = () => STUDIO_INSTRUMENTS.map((item) => ({ id: item.id, name: item.name, instrument: item.id, events: [] as StudioNoteEvent[], muted: false, solo: false, volume: 100 }));

export default function MusicStudio() {
  const engine = useMemo(() => new MusicStudioEngine(), []);
  const [instrument, setInstrument] = useState<StudioInstrument>("piano");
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
  const [playing, setPlaying] = useState(false);
  const [ready, setReady] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState("点按琴键即可开始演奏");
  const startedAt = useRef(0);
  const activeKeys = useRef(new Map<number, string>());
  const activeNoteMeta = useRef(new Map<number, { id: string; instrument: StudioInstrument; trackId: StudioInstrument; recorded: boolean; startBeat: number }>());
  const recordingStarts = useRef(new Map<string, number>());

  useEffect(() => {
    try {
      const raw = kvGet("music-studio-project-v1");
      if (raw) {
        const saved = JSON.parse(raw) as { instrument?: StudioInstrument; bpm?: number; events?: StudioNoteEvent[]; tracks?: Array<{ instrument: StudioInstrument; events: StudioNoteEvent[]; muted?: boolean; solo?: boolean; volume?: number }>; drumPattern?: boolean[][] };
        if (saved.instrument && STUDIO_INSTRUMENTS.some((item) => item.id === saved.instrument)) { setInstrument(saved.instrument); setSelectedTrackId(saved.instrument); }
        if (Array.isArray(saved.tracks)) setTracks(createTracks().map((base) => {
          const stored = saved.tracks!.find((track) => track.instrument === base.instrument);
          return stored ? { ...base, events: Array.isArray(stored.events) ? stored.events : [], muted: Boolean(stored.muted), solo: Boolean(stored.solo), volume: Math.max(0, Math.min(100, stored.volume ?? 100)) } : base;
        }));
        else if (Array.isArray(saved.events)) setTracks(createTracks().map((track) => ({ ...track, events: saved.events!.filter((event) => event.instrument === track.instrument) })));
        if (typeof saved.bpm === "number") setBpm(Math.max(50, Math.min(180, saved.bpm)));

        if (Array.isArray(saved.drumPattern) && saved.drumPattern.length === 3) setDrumPattern(saved.drumPattern.map((row) => Array.from({ length: STEP_COUNT }, (_, index) => Boolean(row?.[index]))));
      }
    } catch { setMessage("上次作品读取失败，已为你打开空白工程"); }
    setLoaded(true);
  }, []);

  useEffect(() => engine.setVolume(volume / 100), [engine, volume]);

  useEffect(() => () => engine.dispose(), [engine]);

  useEffect(() => {
    if (!loaded) return;
    kvSet("music-studio-project-v1", JSON.stringify({ instrument: selectedTrackId, bpm, tracks, drumPattern }));
  }, [bpm, drumPattern, instrument, loaded, selectedTrackId, tracks]);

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
    if (!ready && !(await ensureAudio())) return;
    const id = `take-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    activeKeys.current.set(pitch, id);
    const trackId = selectedTrackId;
    const startBeat = recording ? Math.round(((performance.now() - startedAt.current) / 1000) * bpm / 60 * 4) / 4 : 0;
    activeNoteMeta.current.set(pitch, { id, instrument, trackId, recorded: recording, startBeat });
    engine.play(instrument, pitch, 0.82, instrument === "violin" ? 1.2 : 0.34, id);
    if (recording) {
      recordingStarts.current.set(id, startBeat);
      setEvents((prev) => [...prev, { id, instrument, pitch, velocity: 0.82, startBeat, durationBeats: instrument === "drums" ? 0.25 : 0.125 }]);
    }
  }, [bpm, engine, ensureAudio, instrument, playing, ready, recording, selectedTrackId, setEvents]);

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
    setEvents([]);
    startedAt.current = performance.now();
    setRecording(true);
    setPlaying(false);
    setMessage("正在录制 · 放心弹，结束后可以回放");
  };

  const stopRecording = () => {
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
    setPlaying(true);
    setMessage("正在播放你的作品");
    const mixedEvents = audibleTracks.flatMap((track) => track.events.map((event) => ({ ...event, velocity: event.velocity * track.volume / 100 })));
    const combinedEvents = [...mixedEvents, ...patternEvents];
    if (!combinedEvents.length) return;
    engine.playSequence(combinedEvents, bpm, () => {
      setPlaying(false);
      setMessage("播放完成");
    });
  };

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
        .ms-instruments{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:7px}
        .ms-instrument{border:1px solid #e9e1ec;background:#fff;border-radius:12px;padding:10px 3px;color:#776d7d;font-size:11px;min-width:0}
        .ms-instrument[aria-pressed=true]{background:#f2e8f6;border-color:#c8afd2;color:#765783;font-weight:700}
        .ms-instrument span{display:block;font-size:18px;margin-bottom:4px}
        .ms-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
        .ms-btn{border:0;border-radius:12px;padding:10px 14px;background:#eee7f1;color:#72567f;font-size:12px;font-weight:700}
        .ms-btn.primary{background:#8d6b9b;color:#fff}
        .ms-btn:disabled{opacity:.4}
        .ms-tempo{display:flex;align-items:center;gap:8px;margin-left:auto;font-size:12px;color:#777}
        .ms-tempo input{width:92px;accent-color:#9875a6}
        .ms-keys{position:relative;display:flex;gap:2px;height:132px;touch-action:pan-y;user-select:none}
        .ms-key{border:1px solid #e0d9e4;border-radius:0 0 9px 9px;background:linear-gradient(#fff 0%,#fff 88%,#f3eff5 100%);box-shadow:0 3px 0 #d8d0dc;color:#777;display:flex;align-items:flex-end;justify-content:center;padding:0 0 10px;font-size:9px;user-select:none;-webkit-user-select:none;touch-action:none}.ms-key.white{position:relative;z-index:1;flex:1;min-width:0}.ms-key.black{position:absolute;z-index:2;top:0;height:78px;width:5.4%;transform:translateX(-50%);border:1px solid #28232d;border-radius:0 0 6px 6px;background:linear-gradient(90deg,#29242e,#4b4550 55%,#211d25);box-shadow:0 3px 0 #17141a;color:#fff;padding-bottom:7px}.ms-key.black:active,.ms-key.black[data-down=true]{background:#80658d;box-shadow:0 1px 0 #594664;transform:translate(-50%,2px)}
        .ms-key:active,.ms-key[data-down=true]{background:#eadcf0;box-shadow:0 1px 0 #d1c0d8;transform:translateY(2px)}
        .ms-drums{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
        .ms-sequencer{display:grid;grid-template-columns:42px repeat(16,minmax(0,1fr));gap:4px;align-items:center;overflow-x:auto}
        .ms-step-label{font-size:10px;color:#827687;text-align:center}
        .ms-step{height:25px;min-width:0;border:1px solid #e5dce9;border-radius:6px;background:#f8f5f9;padding:0}
        .ms-step[data-active=true]{background:#9875a6;border-color:#876494;box-shadow:inset 0 0 0 1px rgba(255,255,255,.35)}
        .ms-pad{aspect-ratio:1;border:1px solid #e5d9e9;border-radius:18px;background:radial-gradient(circle at 35% 25%,#fff,#eee5f2);color:#856b90;font-size:14px;font-weight:700}
        .ms-pad span{display:block;font-size:27px;margin-bottom:8px}
        .ms-take{display:flex;align-items:center;justify-content:space-between;font-size:12px;color:#817989}
        .ms-take strong{color:#68566f}
        .ms-wave{display:flex;align-items:center;gap:3px;height:38px;margin-top:10px;overflow:hidden}
        .ms-wave i{display:block;flex:1;min-width:2px;border-radius:3px;background:#d6c3df;height:var(--h)}
        .ms-empty{font-size:12px;color:#aaa2ad;text-align:center;padding:15px 0}
        @media(max-width:360px){.ms-instruments{gap:4px}.ms-instrument{font-size:10px;padding:8px 1px}.ms-keys{height:116px}.ms-key.black{height:68px}}
      `}</style>
      <div className="ms-head">
        <div><div className="ms-kicker">CREATE TOGETHER</div><div className="ms-title">音乐工作室</div><div className="ms-sub">先把脑海里的旋律，真正弹出来。</div></div>
        <div className="ms-status">{recording ? "● 正在录制" : playing ? "♫ 正在播放" : ready ? "音频就绪" : "待启动"}</div>
      </div>

      <div className="ms-panel">
        <div className="ms-label">选择乐器</div>
        <div className="ms-instruments">
          {STUDIO_INSTRUMENTS.map((item, index) => (
            <button key={item.id} type="button" className="ms-instrument" aria-pressed={instrument === item.id} onClick={() => { setInstrument(item.id); setSelectedTrackId(item.id); }}>
              <span>{["🎹", "🥁", "🎛️", "🎸", "🎻"][index]}</span>{item.name}
            </button>
          ))}
        </div>
      </div>

      <div className="ms-panel">
        <div className="ms-toolbar">
          {!recording ? <button type="button" className="ms-btn primary" onClick={startRecording}>● 录制</button> : <button type="button" className="ms-btn primary" onClick={stopRecording}>■ 结束录制</button>}
          <button type="button" className="ms-btn" disabled={!tracks.some((track) => track.events.length && !track.muted) && !drumPattern.some((row) => row.some(Boolean)) || recording || playing} onClick={playTake}>▶ 回放</button>
          <button type="button" className="ms-btn" disabled={!tracks.some((track) => track.events.length) && !drumPattern.some((row) => row.some(Boolean)) || recording || playing} onClick={() => { setTracks((prev) => prev.map((track) => ({ ...track, events: [] }))); setDrumPattern(EMPTY_DRUM_PATTERN()); setMessage("已清空全部音轨"); }}>清空</button>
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
        <div className="ms-label">{instrument === "drums" ? "敲击鼓垫" : "触屏键盘"} · {instrument === "violin" ? "按住音符感受延音" : "支持连续点按"}</div>
        {instrument === "drums" ? (
          <div className="ms-drums">
            {drumPads.map((pad) => <button key={pad.pitch} type="button" className="ms-pad" onPointerDown={(e) => { e.preventDefault(); void noteOn(pad.pitch); }} onPointerUp={() => noteOff(pad.pitch)} onPointerCancel={() => noteOff(pad.pitch)}><span>{pad.symbol}</span>{pad.label}</button>)}
          </div>
        ) : (
          <div className="ms-keys">
            {PITCHES.map((pitch) => {
              const semitone = pitch % 12;
              const black = BLACK_KEYS.has(semitone);
              const whiteIndex = PITCHES.slice(0, pitch - 60).filter((value) => !BLACK_KEYS.has(value % 12)).length;
              const left = black ? `${(whiteIndex / WHITE_KEY_COUNT) * 100}%` : undefined;
              return (
                <button
                  key={pitch}
                  type="button"
                  className={`ms-key ${black ? "black" : "white"}`}
                  style={black ? { left } : undefined}
                  data-down={activeKeys.current.has(pitch)}
                  aria-label={`${PITCH_NAMES[semitone]} ${Math.floor(pitch / 12) - 1}`}
                  onPointerDown={(e) => { e.preventDefault(); void noteOn(pitch); }}
                  onPointerUp={() => noteOff(pitch)}
                  onPointerLeave={() => noteOff(pitch)}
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
                  <button key={step} type="button" className="ms-step" data-active={active} aria-label={`${["底鼓", "军鼓", "踩镲"][row]}第 ${step + 1} 步`} aria-pressed={active} onClick={() => setDrumPattern((prev) => prev.map((line, lineIndex) => lineIndex === row ? line.map((value, index) => index === step ? !value : value) : line))} />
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
    </section>
  );
}
