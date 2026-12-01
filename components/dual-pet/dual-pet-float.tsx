"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Heart, Hand, Angry, ThumbsDown, Smile, Sparkles } from "lucide-react";
import { kvGet, kvSet } from "@/lib/kv-db";
import { CHAT_MESSAGE_PUSHED_EVENT, findChatSessionById, getActiveChatSessionId, pushChatMessage, type ChatMessage } from "@/lib/chat-storage";
import { loadDualPetSettings, subscribeDualPetSettings, type DualPetSettings } from "@/lib/dual-pet-settings";
import { loadMediaObjectUrl } from "@/lib/media-cache-storage";
import "./dual-pet.css";

type Mood = "neutral" | "happy" | "sad" | "angry" | "shy" | "tired" | "hurt";
type Action = "kiss" | "hug" | "pat" | "bonk" | "scold" | "makeup" | "hand" | "separate";
type Phase = "idle" | "approach" | "interaction" | "holding" | "resisting" | "argument" | "apology";
type PetState = { userMood: Mood; roleMood: Mood; affection: number; phase: Phase; action: Action | null; showApology: boolean; lastInteractionAt: number; lastMoodAt: number };
const STATE_KEY = "ai_phone_dual_pet_state_v2";
const LAST_SESSION_KEY = "ai_phone_dual_pet_last_private_session_v1";
const PENDING_INTERACTION_KEY = "ai_phone_dual_pet_pending_interaction_v1";
const INITIAL: PetState = { userMood: "neutral", roleMood: "neutral", affection: 50, phase: "idle", action: null, showApology: false, lastInteractionAt: 0, lastMoodAt: 0 };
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
    const phase: Phase = saved.phase === "resisting" ? "holding" : ["holding", "argument", "apology"].includes(String(saved.phase)) ? saved.phase as Phase : "idle";
    return { ...INITIAL, ...saved, phase, action: phase === "holding" ? "hand" : saved.action ?? null, affection: clamp(Number(saved.affection ?? 50)) };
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
  const [nativeOverlayActive, setNativeOverlayActive] = useState(false);
  const [userAvatarUrl, setUserAvatarUrl] = useState<string | null>(null);
  const [roleAvatarUrl, setRoleAvatarUrl] = useState<string | null>(null);
  const [userAvatarData, setUserAvatarData] = useState<string>("");
  const [roleAvatarData, setRoleAvatarData] = useState<string>("");
  const nativeEventIds = useRef(new Set<string>());
  const [pet, setPet] = useState<PetState>(readState);
  const [menu, setMenu] = useState<"user" | "role" | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [pull, setPull] = useState(0);
  const [dragging, setDragging] = useState<"user" | "role" | null>(null);
  const dragStart = useRef<{ x: number; y: number } | null>(null);
  const movedDuringDrag = useRef(false);
  const longPressTimer = useRef<number | null>(null);
  const longPressed = useRef(false);
  const timers = useRef<number[]>([]);
  const pendingInteraction = useRef<{ sessionId: string; action: Action; count: number; timer: number } | null>(null);
  const persist = useCallback((next: PetState) => { setPet(next); kvSet(STATE_KEY, JSON.stringify(next)); }, []);
  const later = useCallback((fn: () => void, delay: number) => { const id = window.setTimeout(fn, delay); timers.current.push(id); }, []);
  const flushInteraction = useCallback(() => {
    const pending = pendingInteraction.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    const session = findChatSessionById(pending.sessionId);
    if (!session || session.isGroup) {
      pendingInteraction.current = null;
      kvSet(PENDING_INTERACTION_KEY, "");
      return;
    }
    const labels: Record<Action, string> = { kiss: "亲亲", hug: "抱抱", pat: "摸头", bonk: "爆锤", scold: "谴责", makeup: "求和", hand: "牵手", separate: "强行分开" };
    pushChatMessage({ sessionId: pending.sessionId, role: "system", content: pending.count > 1 ? `桌宠互动：连续${labels[pending.action]} × ${pending.count}` : `桌宠互动：${labels[pending.action]}`, origin: "chat" });
    // Clear only after the chat message has been committed to chat storage.
    pendingInteraction.current = null;
    kvSet(PENDING_INTERACTION_KEY, "");
  }, []);
  const recordInteraction = useCallback((action: Action) => {
    const activeId = getActiveChatSessionId();
    const activeSession = activeId ? findChatSessionById(activeId) : null;
    if (activeSession && !activeSession.isGroup && activeId) kvSet(LAST_SESSION_KEY, activeId);
    if (activeId && (!activeSession || activeSession.isGroup)) return;
    const sessionId = activeId || kvGet(LAST_SESSION_KEY);
    const session = sessionId ? findChatSessionById(sessionId) : null;
    if (!sessionId || !session || session.isGroup) return;
    const current = pendingInteraction.current;
    if (current && current.sessionId === sessionId && current.action === action) {
      window.clearTimeout(current.timer);
      current.count += 1;
      kvSet(PENDING_INTERACTION_KEY, JSON.stringify({ sessionId, action, count: current.count }));
      current.timer = window.setTimeout(flushInteraction, 4200);
      return;
    }
    flushInteraction();
    pendingInteraction.current = { sessionId, action, count: 1, timer: window.setTimeout(flushInteraction, 4200) };
    kvSet(PENDING_INTERACTION_KEY, JSON.stringify({ sessionId, action, count: 1 }));
  }, [flushInteraction]);
  useEffect(() => subscribeDualPetSettings(() => setSettings(loadDualPetSettings())), []);
  useEffect(() => {
    if (pendingInteraction.current) return;
    try {
      const raw = kvGet(PENDING_INTERACTION_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as { sessionId?: string; action?: Action; count?: number };
      const session = saved.sessionId ? findChatSessionById(saved.sessionId) : null;
      if (!saved.sessionId || !saved.action || !session || session.isGroup) {
        kvSet(PENDING_INTERACTION_KEY, "");
        return;
      }
      pendingInteraction.current = {
        sessionId: saved.sessionId,
        action: saved.action,
        count: Math.max(1, Number(saved.count) || 1),
        timer: window.setTimeout(flushInteraction, 4200),
      };
    } catch {
      kvSet(PENDING_INTERACTION_KEY, "");
    }
  }, [flushInteraction]);
  useEffect(() => {
    type NativePetBridge = {
      setDualPetEnabled?: (enabled: boolean) => boolean;
      isDualPetOverlayRunning?: () => boolean;
    };
    const bridge = (window as Window & { AndroidShell?: NativePetBridge }).AndroidShell;
    if (!bridge?.setDualPetEnabled) { setNativeOverlayActive(false); return; }
    const started = bridge.setDualPetEnabled(settings.enabled);
    setNativeOverlayActive(settings.enabled && started);
    // Overlay permission may be granted in Android Settings after this call.
    // Poll only this tiny native state flag; never depend on WebView timers for service lifetime.
    const timer = window.setInterval(() => {
      setNativeOverlayActive(settings.enabled && Boolean(bridge.isDualPetOverlayRunning?.()));
    }, 1200);
    return () => window.clearInterval(timer);
  }, [settings.enabled]);
  useEffect(() => {
    type NativePetBridge = { setDualPetConfigJson?: (json: string) => void };
    const bridge = (window as Window & { AndroidShell?: NativePetBridge }).AndroidShell;
    if (!settings.enabled || !bridge?.setDualPetConfigJson) return;
    bridge.setDualPetConfigJson(JSON.stringify({
      userLabel: settings.userLabel, roleLabel: settings.roleLabel,
      scale: settings.scale, opacity: settings.opacity,
      userMood: pet.userMood, roleMood: pet.roleMood, affection: pet.affection,
      phase: pet.phase, interactionPosition: settings.interactionPosition,
      roleCharacterId: (() => {
        const activeId = getActiveChatSessionId();
        const session = activeId ? findChatSessionById(activeId) : null;
        const value = session as unknown as { characterId?: string; character?: { id?: string } } | null;
        return String(value?.characterId ?? value?.character?.id ?? "");
      })(),
      userAvatarData, roleAvatarData,
    }));
  }, [settings, pet.userMood, pet.roleMood, pet.affection, pet.phase, nativeOverlayActive, userAvatarData, roleAvatarData]);
  useEffect(() => {
    let cancelled = false;
    let userUrl: string | null = null;
    let roleUrl: string | null = null;
    void Promise.all([settings.userAvatarRef ? loadMediaObjectUrl(settings.userAvatarRef) : null, settings.roleAvatarRef ? loadMediaObjectUrl(settings.roleAvatarRef) : null]).then(([user, role]) => {
      if (cancelled) { if (user) URL.revokeObjectURL(user); if (role) URL.revokeObjectURL(role); return; }
      userUrl = user; roleUrl = role; setUserAvatarUrl(user); setRoleAvatarUrl(role);
      const compressAvatar = (url: string | null, setter: (value: string) => void) => {
        if (!url) { setter(""); return; }
        const image = new Image();
        image.onload = () => {
          if (cancelled) return;
          const canvas = document.createElement("canvas");
          canvas.width = 160; canvas.height = 160;
          const context = canvas.getContext("2d");
          if (!context) return;
          const ratio = Math.min(160 / image.width, 160 / image.height);
          const width = image.width * ratio; const height = image.height * ratio;
          context.drawImage(image, (160 - width) / 2, (160 - height) / 2, width, height);
          try { setter(canvas.toDataURL("image/webp", 0.68)); } catch { setter(""); }
        };
        image.src = url;
      };
      compressAvatar(user, setUserAvatarData);
      compressAvatar(role, setRoleAvatarData);
    });
    return () => { cancelled = true; if (userUrl) URL.revokeObjectURL(userUrl); if (roleUrl) URL.revokeObjectURL(roleUrl); };
  }, [settings.userAvatarRef, settings.roleAvatarRef]);
  useEffect(() => () => { timers.current.forEach(window.clearTimeout); if (longPressTimer.current !== null) window.clearTimeout(longPressTimer.current); flushInteraction(); }, [flushInteraction]);
  useEffect(() => {
    if (!pet.lastMoodAt || pet.roleMood === "neutral") return;
    const timer = window.setTimeout(() => setPet(current => {
      if (current.lastMoodAt !== pet.lastMoodAt || current.roleMood === "neutral" || current.phase === "holding") return current;
      const next = { ...current, roleMood: "neutral" as Mood }; kvSet(STATE_KEY, JSON.stringify(next)); return next;
    }), Math.max(0, 5 * 60_000 - (Date.now() - pet.lastMoodAt)));
    return () => window.clearTimeout(timer);
  }, [pet.lastMoodAt, pet.roleMood, pet.phase]);
  useEffect(() => {
    const applyMood = (labels: unknown[]) => {
      const mood = labels.map(moodFromLabel).find(Boolean) as Mood | undefined;
      if (!mood) return;
      setPet(current => { const next = { ...current, roleMood: mood, lastMoodAt: Date.now() }; kvSet(STATE_KEY, JSON.stringify(next)); return next; });
    };
    const onMood = (event: Event) => {
      const detail = (event as CustomEvent<{ emotion?: unknown; label?: unknown; tags?: unknown }>).detail;
      applyMood(Array.isArray(detail?.tags) ? detail.tags : [detail?.emotion, detail?.label]);
    };
    const onChatMessage = (event: Event) => {
      const message = (event as CustomEvent<{ message?: ChatMessage }>).detail?.message;
      if (!message) return;
      const activeSessionId = getActiveChatSessionId();
      const activeSession = activeSessionId ? findChatSessionById(activeSessionId) : null;
      if (activeSessionId && activeSession && !activeSession.isGroup) kvSet(LAST_SESSION_KEY, activeSessionId);
      const targetSessionId = activeSession && !activeSession.isGroup ? activeSessionId : kvGet(LAST_SESSION_KEY);
      if (message.sessionId !== targetSessionId || message.role !== "assistant") return;
      const raw = String(message.rawResponseText || message.content || "");
      const match = raw.match(/["'](?:emotion|mood|情绪|心情|表情)["']\\s*:\\s*["']([^"']{1,24})["']/i)
        || raw.match(/\\[(?:emotion|mood|情绪|心情|表情)\\s*[:：]\\s*([^\\]\\n]{1,24})\\]/i);
      if (match) applyMood([match[1]]);
    };
    window.addEventListener("character-emotion-updated", onMood);
    window.addEventListener(CHAT_MESSAGE_PUSHED_EVENT, onChatMessage);
    return () => {
      window.removeEventListener("character-emotion-updated", onMood);
      window.removeEventListener(CHAT_MESSAGE_PUSHED_EVENT, onChatMessage);
    };
  }, []);
  useEffect(() => {
    if (!settings.enabled || !settings.allowAutonomousInteractions || collapsed || pet.phase !== "idle" || pet.showApology) return;
    const ranges = { low: 150000, normal: 90000, high: 50000 };
    let timer = 0;
    let cancelled = false;
    const schedule = () => {
      timer = window.setTimeout(() => {
        if (cancelled) return;
        if (Math.random() <= 0.42) {
          const action: Action = pet.userMood === "sad" || pet.userMood === "hurt" ? "hug" : Math.random() < 0.25 ? "kiss" : "hug";
          recordInteraction(action);
          setPet(current => {
            if (current.phase !== "idle" || current.showApology || Date.now() - current.lastInteractionAt < 45000) return current;
            const next = { ...current, phase: "interaction" as Phase, action, roleMood: current.userMood === "sad" ? "happy" as Mood : current.roleMood, affection: clamp(current.affection + 1), lastInteractionAt: Date.now() };
            kvSet(STATE_KEY, JSON.stringify(next));
            window.setTimeout(() => setPet(now => { if (now.phase !== "interaction") return now; const done = { ...now, phase: "holding" as Phase, action: "hand" as Action }; kvSet(STATE_KEY, JSON.stringify(done)); return done; }), 1600);
            return next;
          });
        }
        schedule();
      }, ranges[settings.interactionFrequency]);
    };
    schedule();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [settings.enabled, settings.allowAutonomousInteractions, settings.interactionFrequency, pet.phase, pet.userMood, pet.showApology, pet.lastInteractionAt, recordInteraction, collapsed]);
  const runAction = (action: Action) => {
    if (!["idle", "holding"].includes(pet.phase)) return;
    setMenu(null);
    const delta = ACTIONS.find(item => item.id === action)?.delta ?? 0;
    recordInteraction(action);
    if (action === "bonk" || action === "scold") {
      persist({ ...pet, phase: "approach", action, userMood: "angry", roleMood: "sad", affection: clamp(pet.affection + delta), showApology: false, lastInteractionAt: Date.now() });
      later(() => setPet(current => { if (current.phase !== "approach") return current; const next = { ...current, phase: "argument" as Phase }; kvSet(STATE_KEY, JSON.stringify(next)); return next; }), 500);
      later(() => setPet(current => { if (current.phase !== "argument") return current; const next = { ...current, phase: "apology" as Phase, action: "makeup" as Action, showApology: true }; kvSet(STATE_KEY, JSON.stringify(next)); return next; }), 2300);
      return;
    }
    persist({ ...pet, phase: "approach", action, affection: clamp(pet.affection + delta), roleMood: action === "kiss" ? "shy" : "happy", lastInteractionAt: Date.now(), showApology: false });
    later(() => setPet(current => { if (current.phase !== "approach") return current; const next = { ...current, phase: "interaction" as Phase }; kvSet(STATE_KEY, JSON.stringify(next)); return next; }), 500);
    later(() => setPet(current => { if (current.phase !== "interaction") return current; const next = { ...current, phase: "holding" as Phase, action: "hand" as Action }; kvSet(STATE_KEY, JSON.stringify(next)); return next; }), 1750);
  };
  const setMood = (mood: Mood) => {
    setMenu(null);
    setPet(current => { const next = { ...current, userMood: mood, lastMoodAt: Date.now() }; kvSet(STATE_KEY, JSON.stringify(next)); return next; });
    if (mood === "angry") later(() => {
      setPet(current => { if (current.phase !== "idle" && current.phase !== "holding") return current; const next = { ...current, phase: "apology" as Phase, action: "makeup" as Action, roleMood: "sad" as Mood, showApology: true, lastInteractionAt: Date.now() }; kvSet(STATE_KEY, JSON.stringify(next)); return next; });
    }, 400);
  };
  useEffect(() => {
    type NativePetEvent = { id?: string; who?: string; choice?: string };
    type NativePetBridge = {
      getDualPetConfigJson?: () => string;
      getPendingDualPetEvents?: () => string;
      acknowledgeDualPetEvents?: (idsJson: string) => boolean;
    };
    const bridge = (window as Window & { AndroidShell?: NativePetBridge }).AndroidShell;
    if (!bridge?.getDualPetConfigJson) return;
    const sync = () => {
      try {
        const pending = bridge.getPendingDualPetEvents?.();
        if (pending) {
          const events = JSON.parse(pending) as NativePetEvent[];
          const acknowledged: string[] = [];
          for (const item of events) {
            if (!item?.choice) continue;
            // Dispatch is synchronous: the listener records the interaction before
            // returning. Keep the native copy until this dispatch pass completes.
            if (!item.id || !nativeEventIds.current.has(item.id)) {
              window.dispatchEvent(new CustomEvent("floatphone-dual-pet-native-choice", { detail: item }));
            }
            if (item.id) acknowledged.push(item.id);
          }
          if (acknowledged.length) bridge.acknowledgeDualPetEvents?.(JSON.stringify(acknowledged));
        }
        const raw = bridge.getDualPetConfigJson?.();
        if (!raw) return;
        const saved = JSON.parse(raw) as Partial<PetState>;
        if (!saved.userMood && !saved.roleMood && !saved.phase) return;
        setPet(current => {
          const next = { ...current, ...saved, affection: clamp(Number(saved.affection ?? current.affection)) };
          if (next.userMood === current.userMood && next.roleMood === current.roleMood && next.phase === current.phase && next.affection === current.affection) return current;
          kvSet(STATE_KEY, JSON.stringify(next));
          return next;
        });
      } catch { /* Native state sync is best-effort; never interrupt chat UI. */ }
    };
    const onNativeChoice = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string; who?: string; choice?: string }>).detail;
      if (!detail?.choice) return;
      if (detail.id) {
        if (nativeEventIds.current.has(detail.id)) return;
        nativeEventIds.current.add(detail.id);
        if (nativeEventIds.current.size > 240) {
          const oldest = nativeEventIds.current.values().next().value;
          if (oldest) nativeEventIds.current.delete(oldest);
        }
      }
      if (detail.who === "native" && detail.choice === "separate") {
        recordInteraction("separate");
        setPet(current => {
          const next = { ...current, phase: "idle" as Phase, action: null, roleMood: "sad" as Mood, showApology: false };
          kvSet(STATE_KEY, JSON.stringify(next));
          return next;
        });
        return;
      }
      if (detail.who === "native" && detail.choice === "tap") return;
      if (detail.who === "user") {
        if (detail.choice === "accept") {
          recordInteraction("makeup");
          setPet(current => {
            const next = { ...current, phase: "holding" as Phase, action: "hand" as Action, roleMood: "happy" as Mood, userMood: "shy" as Mood, showApology: false, affection: clamp(current.affection + 3) };
            kvSet(STATE_KEY, JSON.stringify(next));
            return next;
          });
        } else if (detail.choice === "wait") {
          setPet(current => {
            const next = { ...current, phase: "idle" as Phase, action: null, showApology: false };
            kvSet(STATE_KEY, JSON.stringify(next));
            return next;
          });
        } else {
          const mood = detail.choice as Mood;
          setPet(current => {
            const next = { ...current, userMood: mood, ...(mood === "angry" ? { phase: "apology" as Phase, roleMood: "sad" as Mood, showApology: true } : {}) };
            kvSet(STATE_KEY, JSON.stringify(next));
            return next;
          });
        }
      } else {
        const action = detail.choice as Action;
        recordInteraction(action);
        setPet(current => {
          const delta = ACTIONS.find(item => item.id === action)?.delta ?? 0;
          const isNativeContact = detail.who === "native";
          const isConflict = action === "bonk" || action === "scold";
          const next = isNativeContact
            ? { ...current, phase: "holding" as Phase, action: "hand" as Action }
            : { ...current, phase: "approach" as Phase, action, ...(isConflict ? { userMood: "angry" as Mood, roleMood: "sad" as Mood, showApology: false } : { roleMood: action === "kiss" ? "shy" as Mood : "happy" as Mood }), affection: clamp(current.affection + delta) };
          kvSet(STATE_KEY, JSON.stringify(next));
          return next;
        });
        if (detail.who !== "native" && (action === "bonk" || action === "scold")) {
          later(() => setPet(current => {
            if (current.phase !== "approach") return current;
            const next = { ...current, phase: "argument" as Phase };
            kvSet(STATE_KEY, JSON.stringify(next));
            return next;
          }), 500);
          later(() => setPet(current => {
            if (current.phase !== "argument") return current;
            const next = { ...current, phase: "apology" as Phase, action: "makeup" as Action, showApology: true };
            kvSet(STATE_KEY, JSON.stringify(next));
            return next;
          }), 2300);
        } else if (detail.who !== "native") {
          later(() => setPet(current => {
            if (current.phase !== "approach") return current;
            const next = { ...current, phase: "interaction" as Phase };
            kvSet(STATE_KEY, JSON.stringify(next));
            return next;
          }), 450);
          later(() => setPet(current => {
            if (current.phase !== "interaction") return current;
            const next = { ...current, phase: "holding" as Phase, action: "hand" as Action };
            kvSet(STATE_KEY, JSON.stringify(next));
            return next;
          }), 1500);
        }
      }
    };
    window.addEventListener("floatphone-dual-pet-native-choice", onNativeChoice);
    window.addEventListener("focus", sync);
    window.addEventListener("pageshow", sync);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      window.removeEventListener("floatphone-dual-pet-native-choice", onNativeChoice);
      window.removeEventListener("focus", sync);
      window.removeEventListener("pageshow", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [later, recordInteraction]);
  const acceptMakeup = () => {
    recordInteraction("makeup");
    const next = { ...pet, phase: "interaction" as Phase, action: "makeup" as Action, roleMood: "happy" as Mood, userMood: "shy" as Mood, affection: clamp(pet.affection + 3), showApology: false, lastInteractionAt: Date.now() };
    persist(next);
    later(() => setPet(current => { const done = { ...current, phase: "holding" as Phase, action: "hand" as Action }; kvSet(STATE_KEY, JSON.stringify(done)); return done; }), 1700);
  };
  const onPetPointerDown = (who: "user" | "role", event: React.PointerEvent<HTMLButtonElement>) => {
    if (pet.phase !== "holding") {
      longPressed.current = false;
      longPressTimer.current = window.setTimeout(() => { longPressed.current = true; setMenu(who); }, 520);
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    dragStart.current = { x: event.clientX, y: event.clientY };
    setDragging(who);
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPetPointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragging || !dragStart.current) return;
    const delta = event.clientX - dragStart.current.x;
    const distance = dragging === "user" ? Math.max(0, -delta) : Math.max(0, delta);
    if (Math.abs(delta) > 8) movedDuringDrag.current = true;
    setPull(Math.min(100, distance));
    if (distance > 8 && pet.phase === "holding") {
      setPet(current => { if (current.phase !== "holding") return current; const next = { ...current, phase: "resisting" as Phase }; kvSet(STATE_KEY, JSON.stringify(next)); return next; });
    }
  };
  const onPetPointerUp = () => {
    if (longPressTimer.current !== null) { window.clearTimeout(longPressTimer.current); longPressTimer.current = null; }
    if (pull >= 82) {
      recordInteraction("separate");
      persist({ ...pet, phase: "idle", action: null, roleMood: "sad", showApology: false, lastInteractionAt: Date.now() });
      setMenu(null);
    } else if (pet.phase === "resisting") {
      persist({ ...pet, phase: "holding", action: "hand" });
    }
    dragStart.current = null; setDragging(null); setPull(0);
  };
  if (!settings.enabled || nativeOverlayActive) return null;
  const interactionTop = settings.interactionPosition === "top" || (settings.interactionPosition === "auto" && typeof window !== "undefined" && window.innerWidth < 700);
  const tapPet = (who: "user" | "role", event: React.MouseEvent<HTMLButtonElement>) => {
    if (collapsed) { setCollapsed(false); return; }
    if (movedDuringDrag.current) { movedDuringDrag.current = false; return; }
    if (longPressed.current) { longPressed.current = false; return; }
    const touchedHead = (event.target as HTMLElement).closest(".dual-pet-face") !== null;
    setPet(current => {
      const next = who === "user"
        ? { ...current, userMood: (touchedHead ? "happy" : "neutral") as Mood }
        : { ...current, roleMood: (touchedHead ? "shy" : "happy") as Mood, affection: clamp(current.affection + 1), lastMoodAt: Date.now() };
      kvSet(STATE_KEY, JSON.stringify(next));
      return next;
    });
  };
  const sharedProps = (who: "user" | "role") => ({
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => onPetPointerDown(who, event),
    onPointerMove: onPetPointerMove,
    onPointerUp: onPetPointerUp,
    onPointerCancel: onPetPointerUp,
  });
  return (
    <div className={`dual-pet-root ${collapsed ? "collapsed" : ""} ${["approach", "interaction", "holding", "resisting"].includes(pet.phase) && interactionTop ? "interaction-top" : "interaction-bottom"}`} style={{ opacity: settings.opacity, transform: `scale(${settings.scale})` }}>
      {settings.showAffection && <div className="dual-pet-affection"><Heart size={12} fill="currentColor" /> {pet.affection}<span>{pet.affection < 20 ? "冷淡" : pet.affection < 40 ? "别扭" : pet.affection < 60 ? "日常" : pet.affection < 80 ? "亲近" : "黏人"}</span></div>}
      {pet.showApology && <div className="dual-pet-apology"><span>TA 想和你和好</span><button onClick={acceptMakeup}>接受和好</button><button onClick={() => persist({ ...pet, phase: "idle", action: null, showApology: false })}>再等等</button></div>}
      <button {...sharedProps("user")} className={`dual-pet-person user ${pet.userMood} ${pet.phase} ${pet.action ?? ""} ${collapsed ? "collapsed" : ""}`} style={{ translate: dragging === "user" ? `${-pull * 0.55}px 0` : "0 0" }} onClick={event => tapPet("user", event)} aria-label="我的小人">
        {userAvatarUrl ? <><img className="dual-pet-avatar" src={userAvatarUrl} alt="" /><span className="dual-pet-mood-mark">{moodFace[pet.userMood]}</span></> : <span className="dual-pet-face">{moodFace[pet.userMood]}</span>}<span className="dual-pet-caption">{settings.userLabel}</span>
      </button>
      <button {...sharedProps("role")} className={`dual-pet-person role ${pet.roleMood} ${pet.phase} ${pet.action ?? ""} ${collapsed ? "collapsed" : ""}`} style={{ translate: dragging === "role" ? `${pull * 0.55}px 0` : "0 0" }} onClick={event => tapPet("role", event)} aria-label="角色小人">
        {roleAvatarUrl ? <><img className="dual-pet-avatar" src={roleAvatarUrl} alt="" /><span className="dual-pet-mood-mark">{moodFace[pet.roleMood]}</span></> : <span className="dual-pet-face">{moodFace[pet.roleMood]}</span>}<span className="dual-pet-caption">{settings.roleLabel}</span>
      </button>
      {menu === "role" && <><button className="dual-pet-menu-backdrop" aria-label="关闭菜单" onClick={() => setMenu(null)} /><div className="dual-pet-wheel role-wheel" onPointerDown={event => event.stopPropagation()}>{ACTIONS.map(({ id: actionId, label, icon: Icon }) => <button key={actionId} onClick={() => runAction(actionId)}><Icon size={17}/><span>{label}</span></button>)}</div></>}
      {menu === "user" && <><button className="dual-pet-menu-backdrop" aria-label="关闭菜单" onClick={() => setMenu(null)} /><div className="dual-pet-wheel user-wheel" onPointerDown={event => event.stopPropagation()}>{MOODS.map(mood => <button key={mood} onClick={() => setMood(mood)}><Smile size={16}/><span>{moodText[mood]}</span></button>)}</div></>}
      {pet.phase === "argument" && <div className="dual-pet-action-label">哼！才不理你</div>}
      {pet.phase === "apology" && <div className="dual-pet-action-label">滑跪求和中…</div>}
      {pet.phase === "interaction" && <div className="dual-pet-action-label">{pet.action === "kiss" ? "啵啵！" : pet.action === "hug" ? "抱紧紧" : pet.action === "pat" ? "摸摸头" : pet.action === "makeup" ? "疯狂求和…" : "互动中"}</div>}
      {pet.phase === "holding" && <div className="dual-pet-pull-zone"><span style={{ transform: `scaleX(${1 + pull / 65})` }}>♡</span><small>{pull > 8 ? "再用力一点…" : "牵着手，不想放开"}</small></div>}
      {pet.phase === "resisting" && <div className="dual-pet-pull-zone resisting"><span style={{ transform: `scaleX(${1 + pull / 45})` }}>♡</span><small>{pull >= 82 ? "快分开了！" : "TA 正拉着你的手…"}</small></div>}
      <button className="dual-pet-collapse" onClick={() => setCollapsed(value => !value)}>{collapsed ? "展开" : "收纳"}</button>
      <span className="dual-pet-sparkle"><Sparkles size={12}/></span>
    </div>
  );
}
