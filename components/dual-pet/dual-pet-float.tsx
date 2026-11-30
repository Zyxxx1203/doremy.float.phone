"use client";

import { useEffect, useState } from "react";
import { Heart, Hand, Angry, ThumbsDown, Smile, Frown, X, RotateCcw } from "lucide-react";
import { loadDualPetSettings, saveDualPetSettings, subscribeDualPetSettings, type DualPetSettings } from "@/lib/dual-pet-settings";
import "./dual-pet.css";

type Mood = "neutral" | "happy" | "sad" | "angry" | "shy";
type Action = "kiss" | "hug" | "pat" | "bonk" | "scold" | "makeup";
type PetState = {
  userMood: Mood;
  roleMood: Mood;
  affection: number;
  phase: "idle" | "approach" | "interaction" | "holding" | "argument" | "apology";
  action: Action | null;
  showApology: boolean;
};

const INITIAL: PetState = {
  userMood: "neutral", roleMood: "neutral", affection: 50,
  phase: "idle", action: null, showApology: false,
};
const ACTIONS: { id: Action; label: string; icon: typeof Heart; delta: number }[] = [
  { id: "kiss", label: "亲亲", icon: Heart, delta: 3 },
  { id: "hug", label: "抱抱", icon: Heart, delta: 3 },
  { id: "pat", label: "摸头", icon: Hand, delta: 2 },
  { id: "bonk", label: "爆锤", icon: Angry, delta: -5 },
  { id: "scold", label: "谴责", icon: ThumbsDown, delta: -3 },
];

const moodText: Record<Mood, string> = { neutral: "平静", happy: "开心", sad: "难过", angry: "生气", shy: "害羞" };
const moodEmoji: Record<Mood, string> = { neutral: "☺", happy: "✦", sad: "；；", angry: "💢", shy: "///" };

export function DualPetFloat() {
  const [settings, setSettings] = useState<DualPetSettings>(loadDualPetSettings);
  const [pet, setPet] = useState<PetState>(INITIAL);
  const [menu, setMenu] = useState<"user" | "role" | null>(null);
  const [dragging, setDragging] = useState(false);
  const [pull, setPull] = useState(0);

  useEffect(() => subscribeDualPetSettings(() => setSettings(loadDualPetSettings())), []);\n  useEffect(() => {\n    const disable = () => setSettings(saveDualPetSettings({ ...loadDualPetSettings(), enabled: false }));\n    window.addEventListener("dual-pet-request-disable", disable);\n    return () => window.removeEventListener("dual-pet-request-disable", disable);\n  }, []);
  useEffect(() => {
    if (!settings.enabled || !settings.allowAutonomousInteractions || pet.phase !== "idle") return;
    const ranges = { low: 90000, normal: 55000, high: 30000 };
    const timer = window.setTimeout(() => {
      if (Math.random() > 0.62) {
        setPet(current => current.phase !== "idle" ? current : {
          ...current, phase: "interaction", action: "hug",
          roleMood: current.userMood === "sad" ? "happy" : current.roleMood,
          affection: Math.min(100, current.affection + 1),
        });
        window.setTimeout(() => setPet(current => current.phase === "interaction" ? { ...current, phase: "holding", action: null } : current), 1700);
      }
    }, ranges[settings.interactionFrequency]);
    return () => window.clearTimeout(timer);
  }, [settings.enabled, settings.allowAutonomousInteractions, settings.interactionFrequency, pet.phase, pet.userMood]);

  if (!settings.enabled) return null;

  const runAction = (action: Action) => {
    if (pet.phase !== "idle" && pet.phase !== "holding") return;
    setMenu(null);
    if (action === "bonk" || action === "scold") {
      setPet(current => ({
        ...current, phase: "argument", action,
        userMood: "angry", roleMood: "sad",
        affection: Math.max(0, current.affection + (action === "bonk" ? -5 : -3)),
        showApology: false,
      }));
      return;
    }
    setPet(current => ({
      ...current, phase: "approach", action,
      affection: Math.min(100, current.affection + (action === "kiss" || action === "hug" ? 3 : 2)),
      roleMood: action === "kiss" ? "shy" : "happy",
    }));
    window.setTimeout(() => setPet(current => current.phase === "approach" ? { ...current, phase: "interaction" } : current), 550);
    window.setTimeout(() => setPet(current => current.phase === "interaction" ? { ...current, phase: "holding", action: null } : current), 1750);
  };

  const setMood = (mood: Mood) => {
    setMenu(null);
    setPet(current => ({ ...current, userMood: mood }));
    if (mood === "happy" || mood === "sad" || mood === "angry") {
      window.setTimeout(() => setPet(current => {
        if (current.phase !== "idle" && current.phase !== "holding") return current;
        const response: Action = mood === "happy" ? "kiss" : mood === "sad" ? "hug" : "makeup";
        return { ...current, phase: "interaction", action: response, roleMood: mood === "angry" ? "sad" : "happy", affection: mood === "angry" ? current.affection : Math.min(100, current.affection + 1) };
      }), 450);
    }
  };

  const acceptMakeup = () => {
    setPet(current => ({ ...current, phase: "interaction", action: "hug", roleMood: "happy", userMood: "shy", affection: Math.min(100, current.affection + 5), showApology: false }));
    window.setTimeout(() => setPet(current => ({ ...current, phase: "holding", action: null })), 1700);
  };

  const finishArgument = () => {
    setPet(current => ({ ...current, phase: "idle", action: null, showApology: true }));
  };

  const detach = () => {
    if (pull < 100) { setPull(0); setDragging(false); return; }
    setPet(current => ({ ...current, phase: "idle", action: null }));
    setPull(0); setDragging(false);
  };

  return (
    <div className="dual-pet-root" style={{ opacity: settings.opacity, transform: `scale(${settings.scale})` }}>
      <div className="dual-pet-affection"><Heart size={12} fill="currentColor" /> {pet.affection}</div>
      {pet.showApology && pet.phase === "idle" && (
        <div className="dual-pet-apology">
          <span>TA 想和你和好</span>
          <button onClick={acceptMakeup}>接受和好</button>
          <button onClick={() => setPet(current => ({ ...current, showApology: false }))}>再等等</button>
        </div>
      )}
      <div className={`dual-pet-person user ${pet.userMood} ${pet.phase}`} onClick={() => setMenu(menu === "user" ? null : "user")}>
        <span className="dual-pet-face">{moodEmoji[pet.userMood]}</span><span className="dual-pet-caption">我</span>
      </div>
      <div className={`dual-pet-person role ${pet.roleMood} ${pet.phase}`} onClick={() => setMenu(menu === "role" ? null : "role")}>
        <span className="dual-pet-face">{moodEmoji[pet.roleMood]}</span><span className="dual-pet-caption">TA</span>
      </div>
      {menu === "role" && (
        <div className="dual-pet-wheel role-wheel">
          {ACTIONS.map(({ id, label, icon: Icon }) => <button key={id} onClick={() => runAction(id)}><Icon size={16}/><span>{label}</span></button>)}
        </div>
      )}
      {menu === "user" && (
        <div className="dual-pet-wheel user-wheel">
          {(["happy", "sad", "angry", "shy", "neutral"] as Mood[]).map(mood => <button key={mood} onClick={() => setMood(mood)}><Smile size={16}/><span>{moodText[mood]}</span></button>)}
        </div>
      )}
      {pet.phase === "argument" && <button className="dual-pet-finish" onClick={finishArgument}>冷静一下</button>}
      {pet.phase === "holding" && (
        <div className="dual-pet-pull-zone" onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); setDragging(true); }} onPointerMove={event => { if (dragging) setPull(Math.min(100, pull + Math.abs(event.movementX) * 1.8)); }} onPointerUp={detach}>
          <span style={{ transform: `scaleX(${1 + pull / 80})` }}>♡</span><small>拉开两个人</small>
        </div>
      )}
      {pet.phase === "interaction" && <div className="dual-pet-action-label">{pet.action === "kiss" ? "啵！" : pet.action === "hug" ? "抱紧紧" : pet.action === "pat" ? "摸摸头" : pet.action === "makeup" ? "求和中…" : "互动中"}</div>}
      <button className="dual-pet-close" aria-label="关闭桌宠" onClick={() => window.dispatchEvent(new CustomEvent("dual-pet-request-disable"))}><X size={13}/></button>
    </div>
  );
}
