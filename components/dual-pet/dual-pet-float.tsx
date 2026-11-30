"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Heart, Hand, Angry, ThumbsDown, Smile, X, Sparkles } from "lucide-react";
import { kvGet, kvSet } from "@/lib/kv-db";
import { CHAT_MESSAGE_PUSHED_EVENT, type ChatMessage } from "@/lib/chat-storage";
import { loadDualPetSettings, saveDualPetSettings, subscribeDualPetSettings, type DualPetSettings } from "@/lib/dual-pet-settings";
import "./dual-pet.css";

type Mood = "neutral" | "happy" | "sad" | "angry" | "shy" | "tired" | "hurt";
type Action = "kiss" | "hug" | "pat" | "bonk" | "scold" | "makeup" | "hand";
type Phase = "idle" | "approach" | "interaction" | "holding" | "argument" | "apology";
type PetState = { userMood: Mood; roleMood: Mood; affection: number; lastAffectionDate: string; phase: Phase; action: Action | null; showApology: boolean; lastInteractionAt: number; lastMoodAt: number };
const STATE_KEY = "ai_phone_dual_pet_state_v2";
const todayKey = () => { const now = new Date(); return `${now.getFullYear()}-${now.getMonth()+1}-${now.getDate()}`; };\nconst INITIAL: PetState = { userMood: "neutral", roleMood: "neutral", affection: 50, lastAffectionDate: todayKey(), phase: "idle", action: null, showApology: false, lastInteractionAt: 0, lastMoodAt: 0 };
const ACTIONS: { id: Action; label: string; icon: typeof Heart; delta: number }[] = [
  { id: "kiss", label: "亲亲", icon: Heart, delta: 3 }, { id: "hug", label: "抱抱", icon: Heart, delta: 3 },
  { id: "pat", label: "摸头", icon: Hand, delta: 2 }, { id: "bonk", label: "爆锤", icon: Angry, delta: -5 },
  { id: "scold", label: "谴责", icon: ThumbsDown, delta: -3 },
];
const MOODS: Mood[] = ["happy", "sad", "angry", "shy", "tired", "neutral"];
const moodText: Record<Mood, string> = { neutral: "平静", happy: "开心", sad: "难过", angry: "生气", shy: "害羞", tired: "疲惫", hurt: "委屈" };
const moodFace: Record<Mood, string> = { neutral: "•ᴗ•", happy: "٩(ˊᗜˋ*)و", sad: "｡•́︿•̀｡", angry: "ಠ益ಠ", shy: "⁄(⁄ ⁄•⁄ω⁄•⁄ ⁄)⁄", tired: "－_－", hurt: "；へ；" };
const clamp = (n: number) => Math.max(0, Math.min(100, n));
function readState(): PetState {
  try {
    const raw = kvGet(STATE_KEY);
    if (!raw) return INITIAL;
    const saved = JSON.parse(raw) as Partial<PetState>;
    const phase = saved.phase === "holding" ? "holding" : "idle";
    return {
      ...INITIAL,
      ...saved,
      phase,
      action: phase === "holding" ? "hand" : null,
      showApology: Boolean(saved.showApology) || saved.phase === "argument" || saved.phase === "apology",
      affection: saved.lastAffectionDate === todayKey() ? clamp(Number(saved.affection ?? 50)) : 50,\n      lastAffectionDate: todayKey(),
    };
  } catch { return INITIAL; }
}
function moodFromLabel(label: unknown): Mood | null {
  const value = String(label ?? "").toLowerCase();
  if (/开心|喜悦|高兴|快乐|兴奋|happy|joy|excited/.test(value)) return "happy";
  if (/难过|悲伤|伤心|低落|担心|焦虑|sad|sorrow|worried|anxious/.test(value)) return "sad";
  if (/生气|愤怒|恼火|angry|anger/.test(value)) return "angry";
  if (/害羞|羞涩|脸红|shy|embarrass/.test(value)) return "shy";
  if (/困倦|疲惫|困|tired|sleepy/.test(value)) return "tired";
  if (/委屈|失落|hurt|disappointed/.test(value)) return "hurt";
  if (/平静|冷静|neutral|calm/.test(value)) return "neutral";
  return null;
}

export function DualPetFloat() {
  const [settings, setSettings] = useState<DualPetSettings>(loadDualPetSettings);
  const [pet, setPet] = useState<PetState>(readState);
  const [menu, setMenu] = useState<"user" | "role" | null>(null);
  const [pull, setPull] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [pullStart, setPullStart] = useState(0);
  const timers = useRef<number[]>([]);
  const persist = useCallback((next: PetState) => { setPet(next); kvSet(STATE_KEY, JSON.stringify(next)); }, []);
  const later = useCallback((fn: () => void, delay: number) => { const id = window.setTimeout(fn, delay); timers.current.push(id); }, []);
  useEffect(() => subscribeDualPetSettings(() => setSettings(loadDualPetSettings())), []);\n  useEffect(() => { const disable = () => saveDualPetSettings({ ...loadDualPetSettings(), enabled: false }); window.addEventListener("dual-pet-request-disable", disable); return () => window.removeEventListener("dual-pet-request-disable", disable); }, []);
  useEffect(() => () => timers.current.forEach(window.clearTimeout), []);
  useEffect(() => {
    if (!pet.lastMoodAt || pet.roleMood === "neutral") return;
    const remaining = Math.max(0, 5 * 60_000 - (Date.now() - pet.lastMoodAt));
    const timer = window.setTimeout(() => {
      setPet(current => {
        if (current.lastMoodAt !== pet.lastMoodAt || current.roleMood === "neutral") return current;
        const next = { ...current, roleMood: "neutral" as Mood };
        kvSet(STATE_KEY, JSON.stringify(next));
        return next;
      });
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [pet.lastMoodAt, pet.roleMood]);
  useEffect(() => {
    const applyMood = (labels: unknown[]) => {
      const mood = labels.map(moodFromLabel).find(Boolean) as Mood | undefined;
      if (!mood) return;
      setPet(current => {
        const next = { ...current, roleMood: mood, lastMoodAt: Date.now() };
        kvSet(STATE_KEY, JSON.stringify(next));
        return next;
      });
    };
    const onMood = (event: Event) => {
      const detail = (event as CustomEvent<{ emotion?: unknown; label?: unknown; tags?: unknown }>).detail;
      const labels = Array.isArray(detail?.tags) ? detail.tags : [detail?.emotion, detail?.label];
      applyMood(labels);
    };
    const onChatMessage = (event: Event) => {
      const message = (event as CustomEvent<{ message?: ChatMessage }>).detail?.message;
      if (!message || message.role !== "assistant") return;
      const raw = String(message.rawResponseText || message.content || "");
      const match = raw.match(/["']emotion["']\s*:\s*["'](neutral|happy|sad|angry|shy|worried)["']/i)
        || raw.match(/\[emotion\s*:\s*(neutral|happy|sad|angry|shy|worried)\]/i);
      if (!match) return;
      applyMood([match[1]]);
    };
    window.addEventListener("character-emotion-updated", onMood);
    window.addEventListener(CHAT_MESSAGE_PUSHED_EVENT, onChatMessage);
    return () => {
      window.removeEventListener("character-emotion-updated", onMood);
      window.removeEventListener(CHAT_MESSAGE_PUSHED_EVENT, onChatMessage);
    };
  }, []);
  useEffect(() => {
    if (!settings.enabled || !settings.allowAutonomousInteractions || pet.phase !== "idle" || pet.showApology) return;
    const ranges = { low: 150000, normal: 90000, high: 50000 };
    const id = window.setTimeout(() => {
      setPet(current => {
        if (current.phase !== "idle" || current.showApology || Date.now() - current.lastInteractionAt < 45000) return current;
        const roll = Math.random();
        if (roll > 0.42) return current;
        const action: Action = current.userMood === "sad" || current.userMood === "hurt" ? "hug" : roll < 0.14 ? "kiss" : "hug";
        const next = { ...current, phase: "interaction" as Phase, action, roleMood: current.userMood === "sad" ? "happy" : current.roleMood, affection: clamp(current.affection + 1), lastInteractionAt: Date.now() };
        kvSet(STATE_KEY, JSON.stringify(next));
        window.setTimeout(() => setPet(now => { if (now.phase !== "interaction") return now; const done = { ...now, phase: "holding" as Phase, action: "hand" as Action }; kvSet(STATE_KEY, JSON.stringify(done)); return done; }), 1600);
        return next;
      });
    }, ranges[settings.interactionFrequency]);
    return () => window.clearTimeout(id);
  }, [settings.enabled, settings.allowAutonomousInteractions, settings.interactionFrequency, pet.phase, pet.userMood, pet.showApology, pet.lastInteractionAt]);

  const runAction = (action: Action) => {
    if (pet.phase !== "idle" && pet.phase !== "holding") return;
    setMenu(null);
    const delta = ACTIONS.find(item => item.id === action)?.delta ?? 0;
    if (action === "bonk" || action === "scold") {
      const next = { ...pet, phase: "approach" as Phase, action, userMood: "angry" as Mood, roleMood: "sad" as Mood, affection: clamp(pet.affection + delta), showApology: false, lastInteractionAt: Date.now() };
      persist(next);
      later(() => setPet(current => {
        if (current.phase !== "approach" || (current.action !== "bonk" && current.action !== "scold")) return current;
        const argued = { ...current, phase: "argument" as Phase };
        kvSet(STATE_KEY, JSON.stringify(argued));
        return argued;
      }), 600);
      later(() => setPet(current => { if (current.phase !== "argument") return current; const done = { ...current, phase: "apology" as Phase, action: "makeup" as Action, showApology: true }; kvSet(STATE_KEY, JSON.stringify(done)); return done; }), 2300);
      return;
    }
    const next = { ...pet, phase: "approach" as Phase, action, affection: clamp(pet.affection + delta), roleMood: action === "kiss" ? "shy" as Mood : "happy" as Mood, lastInteractionAt: Date.now(), showApology: false };
    persist(next);
    later(() => setPet(current => { if (current.phase !== "approach") return current; const updated = { ...current, phase: "interaction" as Phase }; kvSet(STATE_KEY, JSON.stringify(updated)); return updated; }), 500);
    later(() => setPet(current => { if (current.phase !== "interaction") return current; const updated = { ...current, phase: "holding" as Phase, action: "hand" as Action }; kvSet(STATE_KEY, JSON.stringify(updated)); return updated; }), 1750);
  };
  const setMood = (mood: Mood) => {
    setMenu(null);
    setPet(current => { const next = { ...current, userMood: mood, lastMoodAt: Date.now() }; kvSet(STATE_KEY, JSON.stringify(next)); return next; });
    if (mood === "happy" || mood === "sad" || mood === "angry") later(() => {
      setPet(current => {
        if (current.phase !== "idle" && current.phase !== "holding") return current;
        if (mood === "angry") {
          const next = { ...current, phase: "apology" as Phase, action: "makeup" as Action, roleMood: "sad" as Mood, showApology: true, lastInteractionAt: Date.now() };
          kvSet(STATE_KEY, JSON.stringify(next));
          window.setTimeout(() => setPet(now => { if (now.phase !== "apology") return now; const done = { ...now, phase: "idle" as Phase, action: null, showApology: true }; kvSet(STATE_KEY, JSON.stringify(done)); return done; }), 1800);
          return next;
        }
        const action: Action = mood === "happy" ? "kiss" : "hug";
        const next = { ...current, phase: "interaction" as Phase, action, roleMood: "happy" as Mood, affection: clamp(current.affection + 1), lastInteractionAt: Date.now() };
        kvSet(STATE_KEY, JSON.stringify(next));
        window.setTimeout(() => setPet(now => { if (now.phase !== "interaction") return now; const done = { ...now, phase: "holding" as Phase, action: "hand" as Action }; kvSet(STATE_KEY, JSON.stringify(done)); return done; }), 1600);
        return next;
      });
    }, 400);
  };
  const acceptMakeup = () => {
    const next = { ...pet, phase: "interaction" as Phase, action: "makeup" as Action, roleMood: "happy" as Mood, userMood: "shy" as Mood, affection: clamp(pet.affection + 5), showApology: false, lastInteractionAt: Date.now() };
    persist(next);
    later(() => setPet(current => { const done = { ...current, phase: "holding" as Phase, action: "hand" as Action }; kvSet(STATE_KEY, JSON.stringify(done)); return done; }), 1700);
  };
  const detach = () => {
    if (pull >= 72) persist({ ...pet, phase: "idle", action: null, showApology: false });
    setPull(0); setDragging(false); setPullStart(0);
  };
  if (!settings.enabled) return null;

  return (
    <div className="dual-pet-root" style={{ opacity: settings.opacity, transform: `scale(${settings.scale})` }}>
      {settings.showAffection && <div className="dual-pet-affection"><Heart size={12} fill="currentColor" /> {pet.affection}<span>{pet.affection < 20 ? "冷淡" : pet.affection < 40 ? "别扭" : pet.affection < 60 ? "日常" : pet.affection < 80 ? "亲近" : "黏人"}</span></div>}
      {pet.showApology && <div className="dual-pet-apology"><span>TA 想和你和好</span><button onClick={acceptMakeup}>接受和好</button><button onClick={() => { const next = { ...pet, phase: "idle" as Phase, action: null, showApology: false }; persist(next); }}>再等等</button></div>}
      <button className={`dual-pet-person user ${pet.userMood} ${pet.phase} ${pet.action ?? ""}`} onClick={() => setMenu(menu === "user" ? null : "user")} aria-label="我的小人">
        <span className="dual-pet-face">{moodFace[pet.userMood]}</span><span className="dual-pet-caption">{settings.userLabel}</span>
      </button>
      <button className={`dual-pet-person role ${pet.roleMood} ${pet.phase} ${pet.action ?? ""}`} onClick={() => setMenu(menu === "role" ? null : "role")} aria-label="角色小人">
        <span className="dual-pet-face">{moodFace[pet.roleMood]}</span><span className="dual-pet-caption">{settings.roleLabel}</span>
      </button>
      {menu === "role" && <div className="dual-pet-wheel role-wheel">{ACTIONS.map(({ id, label, icon: Icon }) => <button key={id} onClick={() => runAction(id)}><Icon size={16}/><span>{label}</span></button>)}</div>}
      {menu === "user" && <div className="dual-pet-wheel user-wheel">{MOODS.map(mood => <button key={mood} onClick={() => setMood(mood)}><Smile size={15}/><span>{moodText[mood]}</span></button>)}</div>}
      {pet.phase === "argument" && <div className="dual-pet-action-label">哼！才不理你</div>}
      {pet.phase === "apology" && <div className="dual-pet-action-label">滑跪求和中…</div>}
      {pet.phase === "interaction" && <div className="dual-pet-action-label">{pet.action === "kiss" ? "啵啵！" : pet.action === "hug" ? "抱紧紧" : pet.action === "pat" ? "摸摸头" : pet.action === "makeup" ? "疯狂求和…" : "互动中"}</div>}
      {pet.phase === "holding" && <div className="dual-pet-pull-zone" onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); setDragging(true); setPullStart(event.clientX); setPull(0); }} onPointerMove={event => { if (!dragging) return; setPull(Math.min(100, Math.max(pull, Math.abs(event.clientX - pullStart) * 0.8))); }} onPointerUp={detach} onPointerCancel={detach}><span style={{ transform: `scaleX(${1 + pull / 65})` }}>♡</span><small>{pull >= 72 ? "松开分开" : "拖动，试着分开我们"}</small></div>}
      <button className="dual-pet-close" aria-label="关闭桌宠" onClick={() => window.dispatchEvent(new CustomEvent("dual-pet-request-disable"))}><X size={13}/></button>
      <span className="dual-pet-sparkle"><Sparkles size={12}/></span>
    </div>
  );
}
