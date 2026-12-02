"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Heart, Hand, Angry, ThumbsDown, Smile, Sparkles } from "lucide-react";
import { kvGet, kvSet } from "@/lib/kv-db";
import { CHAT_MESSAGE_PUSHED_EVENT, findChatSessionById, getActiveChatSessionId, pushChatMessage, type ChatMessage } from "@/lib/chat-storage";
import { loadDualPetSettings, subscribeDualPetSettings, type DualPetSettings } from "@/lib/dual-pet-settings";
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
  { id: "hand", label: "牵手", icon: Hand, delta: 2 }, { id: "kiss", label: "亲亲", icon: Heart, delta: 3 },
  { id: "hug", label: "抱抱", icon: Heart, delta: 3 }, { id: "pat", label: "摸头", icon: Hand, delta: 2 },
  { id: "bonk", label: "爆锤", icon: Angry, delta: -5 }, { id: "scold", label: "谴责", icon: ThumbsDown, delta: -3 },
];
const PET_SPRITE = 96;
type PartKey = "hair" | "features" | "clothing" | "accessory";
const PART_ORDER: PartKey[] = ["hair", "features", "clothing", "accessory"];
const PART_PREFIX: Record<PartKey, string> = { hair: "hair", features: "feat", clothing: "cloth", accessory: "acc" };
const EXPRESSION_ATLAS = "/dual-pet/expressions/expressions-atlas.webp";
function expressionTiles(mood: Mood): number[] {
  if (mood === "shy") return [0];
  if (mood === "angry") return [1];
  if (mood === "sad" || mood === "hurt") return [2, 3, 4];
  if (mood === "happy") return [5, 6, 7];
  return [];
}
function partSrc(palette: string, key: PartKey, id: string): string | null {
  if (key === "accessory" && id === "00") return null;
  return `/dual-pet/parts/${palette}/${PART_PREFIX[key]}-${id}.png`;
}
function partSources(palette: string, parts: { hair: string; features: string; clothing: string; accessory: string }): string[] {
  return PART_ORDER.map(key => partSrc(palette, key, parts[key])).filter((src): src is string => Boolean(src));
}
const HEART_LINK_MS = 6500;
const MOODS: Mood[] = ["happy", "sad", "angry", "shy", "tired", "neutral"];
const moodText: Record<Mood, string> = { neutral: "平静", happy: "开心", sad: "难过", angry: "生气", shy: "害羞", tired: "疲惫", hurt: "委屈" };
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
  const nativeEventIds = useRef(new Set<string>());
  const [pet, setPet] = useState<PetState>(readState);
  const [menu, setMenu] = useState<"user" | "role" | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [roleBubble, setRoleBubble] = useState("");
  const bubbleTimer = useRef<number | null>(null);
  const recallTimer = useRef<number | null>(null);
  const [pull, setPull] = useState(0);
  const [petOffsets, setPetOffsets] = useState({ user: 0, role: 0 });
  const [dragging, setDragging] = useState<"user" | "role" | null>(null);
  const [separatedAt, setSeparatedAt] = useState(0);
  const [avatarData, setAvatarData] = useState({ user: "", role: "", userHair: "", roleHair: "", userExpression: "", roleExpression: "" });
  const dragStart = useRef<{ x: number; y: number } | null>(null);
  const movedDuringDrag = useRef(false);
  const longPressTimer = useRef<number | null>(null);
  const longPressed = useRef(false);
  const timers = useRef<number[]>([]);
  const pendingInteraction = useRef<{ sessionId: string; action: Action; count: number; timer: number } | null>(null);
  const persist = useCallback((next: PetState) => { setPet(next); kvSet(STATE_KEY, JSON.stringify(next)); }, []);
  const speakAsRole = useCallback(() => {
    const lines: Record<Mood,string[]> = { neutral:["嗯？怎么啦？","我在呢。","要不要过来陪我？"], happy:["嘿嘿，喜欢你。","今天也想黏着你。","再陪我一会儿嘛。"], sad:["是不是我哪里做得不好？","我有一点点难过。","可以抱抱我吗？"], angry:["哼，我还没消气呢。","你先听我说嘛。"], shy:["别一直看我啦……","你这样我会害羞的。","再靠近一点点？"], tired:["今天有点累，想靠着你。","让我歇一会儿嘛。"], hurt:["我其实有点委屈。","你还愿意理我吗？"] };
    const choices=lines[pet.roleMood]||lines.neutral; setRoleBubble(choices[Math.floor(Math.random()*choices.length)]);
    if(bubbleTimer.current!==null) window.clearTimeout(bubbleTimer.current); bubbleTimer.current=window.setTimeout(()=>setRoleBubble(""),3200);
  },[pet.roleMood]);
  const later = useCallback((fn: () => void, delay: number) => { const id = window.setTimeout(fn, delay); timers.current.push(id); }, []);
  useEffect(() => {
    if (!separatedAt) return;
    const timer = window.setTimeout(() => setSeparatedAt(0), HEART_LINK_MS);
    return () => window.clearTimeout(timer);
  }, [separatedAt]);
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
  const userPartKey = `${settings.userPalette}:${settings.userParts.hair}:${settings.userParts.features}:${settings.userParts.clothing}:${settings.userParts.accessory}`;
  const rolePartKey = `${settings.rolePalette}:${settings.roleParts.hair}:${settings.roleParts.features}:${settings.roleParts.clothing}:${settings.roleParts.accessory}`;
  useEffect(() => {
    let cancelled = false;
    const loadImage = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error(src));
      image.src = src;
    });
    const compose = async (palette: string, parts: { hair: string; features: string; clothing: string; accessory: string }, hairColor: string, mood: Mood) => {
      const variants = expressionTiles(mood);
      const expressionIndex = variants.length ? variants[Math.floor(Math.random() * variants.length)] : -1;
      const expressionAtlas = expressionIndex >= 0 ? await loadImage(EXPRESSION_ATLAS).catch(() => null) : null;
      const canvas = document.createElement("canvas");
      canvas.width = 384;
      canvas.height = 384;
      const context = canvas.getContext("2d");
      const hairCanvas = document.createElement("canvas"); hairCanvas.width = 384; hairCanvas.height = 384;
      const hairContext = hairCanvas.getContext("2d");
      if (!context || !hairContext) return { avatar: "", hair: "", expression: "" };
      const expressionCanvas = document.createElement("canvas"); expressionCanvas.width = 384; expressionCanvas.height = 384;
      const expressionContext = expressionCanvas.getContext("2d");
      for (const key of PART_ORDER) {
        const src = partSrc(palette, key, parts[key]);
        if (!src) continue;
        const image = await loadImage(src);
        context.drawImage(image, 0, 0, 384, 384);
        // PSD expression layers are transparent face overlays. Draw them after
        // the facial base and before clothing/accessories; Android receives this
        // same composed PNG, so the two renderers stay visually consistent.
        if (key === "features" && expressionAtlas && expressionIndex >= 0) {
          if (expressionContext) expressionContext.drawImage(expressionAtlas, (expressionIndex % 4) * (expressionAtlas.naturalWidth / 4), Math.floor(expressionIndex / 4) * (expressionAtlas.naturalHeight / 2), expressionAtlas.naturalWidth / 4, expressionAtlas.naturalHeight / 2, 0, 0, 384, 384);
        }
        if (key === "hair") {
          hairContext.drawImage(image, 0, 0, 384, 384);
          const hex = hairColor.replace("#", "");
          const tintRgb = [0, 2, 4].map(offset => parseInt(hex.slice(offset, offset + 2), 16));
          for (const target of [context, hairContext]) {
            const frame = target.getImageData(0, 0, 384, 384);
            const pixels = frame.data;
            for (let index = 0; index < pixels.length; index += 4) {
              if (pixels[index + 3] === 0) continue;
              const luminance = (pixels[index] * 0.2126 + pixels[index + 1] * 0.7152 + pixels[index + 2] * 0.0722) / 255;
              pixels[index] = tintRgb[0] * luminance;
              pixels[index + 1] = tintRgb[1] * luminance;
              pixels[index + 2] = tintRgb[2] * luminance;
            }
            target.putImageData(frame, 0, 0);
          }
        }
      }
      return { avatar: canvas.toDataURL("image/png"), hair: hairCanvas.toDataURL("image/png"), expression: expressionContext && expressionIndex >= 0 ? expressionCanvas.toDataURL("image/png") : "" };
    };
    Promise.all([compose(settings.userPalette, settings.userParts, settings.userHairColor, pet.userMood), compose(settings.rolePalette, settings.roleParts, settings.roleHairColor, pet.roleMood)])
      .then(([user, role]) => { if (!cancelled) setAvatarData({ user: user.avatar, role: role.avatar, userHair: user.hair, roleHair: role.hair, userExpression: user.expression, roleExpression: role.expression }); })
      .catch(() => { if (!cancelled) setAvatarData({ user: "", role: "", userHair: "", roleHair: "", userExpression: "", roleExpression: "" }); });
    return () => { cancelled = true; };
  }, [userPartKey, rolePartKey, settings.userHairColor, settings.roleHairColor, pet.userMood, pet.roleMood]);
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
      userLabel: "", roleLabel: "", collapseActionEnabled: settings.collapseActionEnabled,
      scale: settings.scale, opacity: settings.opacity,
      userMood: pet.userMood, roleMood: pet.roleMood, affection: pet.affection,
      phase: pet.phase, interactionPosition: settings.interactionPosition,
      roleCharacterId: (() => {
        const activeId = getActiveChatSessionId();
        const session = activeId ? findChatSessionById(activeId) : null;
        const value = session as unknown as { characterId?: string; character?: { id?: string } } | null;
        return String(value?.characterId ?? value?.character?.id ?? "");
      })(),
      userAppearance: settings.userAppearance, roleAppearance: settings.roleAppearance,
    }));
  }, [settings, pet.userMood, pet.roleMood, pet.affection, pet.phase, nativeOverlayActive]);
  useEffect(() => {
    type NativePetBridge = { setDualPetConfigJson?: (json: string) => void };
    const bridge = (window as Window & { AndroidShell?: NativePetBridge }).AndroidShell;
    if (!avatarData.user || !avatarData.role || !bridge?.setDualPetConfigJson) return;
    bridge.setDualPetConfigJson(JSON.stringify({
      userAvatarData: avatarData.user,
      roleAvatarData: avatarData.role,
    }));
  }, [avatarData]);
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
    setSeparatedAt(0);
    const delta = ACTIONS.find(item => item.id === action)?.delta ?? 0;
    recordInteraction(action);
    if (action === "bonk" || action === "scold") {
      persist({ ...pet, phase: "approach", action, userMood: "angry", roleMood: "sad", affection: clamp(pet.affection + delta), showApology: false, lastInteractionAt: Date.now() });
      later(() => setPet(current => { if (current.phase !== "approach") return current; const next = { ...current, phase: "argument" as Phase }; kvSet(STATE_KEY, JSON.stringify(next)); return next; }), 500);
      later(() => setPet(current => { if (current.phase !== "argument") return current; const next = { ...current, phase: "apology" as Phase, action: "makeup" as Action, showApology: true }; kvSet(STATE_KEY, JSON.stringify(next)); return next; }), 2300);
      return;
    }
    if (action === "hand") {
      persist({ ...pet, phase: "approach", action, affection: clamp(pet.affection + delta), roleMood: "happy", lastInteractionAt: Date.now(), showApology: false });
      later(() => setPet(current => {
        if (current.phase !== "approach") return current;
        const next = { ...current, phase: "holding" as Phase, action: "hand" as Action, roleMood: "shy" as Mood };
        kvSet(STATE_KEY, JSON.stringify(next));
        return next;
      }), 560);
      return;
    }
    persist({ ...pet, phase: "approach", action, affection: clamp(pet.affection + delta), roleMood: action === "kiss" ? "shy" : "happy", lastInteractionAt: Date.now(), showApology: false });
    later(() => setPet(current => { if (current.phase !== "approach") return current; const next = { ...current, phase: "interaction" as Phase }; kvSet(STATE_KEY, JSON.stringify(next)); return next; }), 520);
    later(() => setPet(current => { if (current.phase !== "interaction") return current; const next = { ...current, phase: "holding" as Phase, action: "hand" as Action }; kvSet(STATE_KEY, JSON.stringify(next)); return next; }), 2380);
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
        setSeparatedAt(Date.now());
        setPet(current => {
          const next = { ...current, phase: "idle" as Phase, action: null, roleMood: "sad" as Mood, userMood: "hurt" as Mood, showApology: false };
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
    setSeparatedAt(0);
    const next = { ...pet, phase: "interaction" as Phase, action: "makeup" as Action, roleMood: "happy" as Mood, userMood: "shy" as Mood, affection: clamp(pet.affection + 3), showApology: false, lastInteractionAt: Date.now() };
    persist(next);
    later(() => setPet(current => { const done = { ...current, phase: "holding" as Phase, action: "hand" as Action }; kvSet(STATE_KEY, JSON.stringify(done)); return done; }), 1700);
  };
  const onPetPointerDown = (who: "user" | "role", event: React.PointerEvent<HTMLButtonElement>) => {
    dragStart.current = { x: event.clientX, y: event.clientY };
    movedDuringDrag.current = false; longPressed.current = false;
    setDragging(who); setPull(0); event.currentTarget.setPointerCapture(event.pointerId);
    if (pet.phase !== "holding") {
      if (longPressTimer.current !== null) window.clearTimeout(longPressTimer.current);
      longPressTimer.current = window.setTimeout(() => { longPressed.current = true; setMenu(who); }, 520);
    }
  };
  const onPetPointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragStart.current || !dragging || longPressed.current) return;
    const dx = event.clientX - dragStart.current.x;
    const dy = event.clientY - dragStart.current.y;
    if (Math.hypot(dx, dy) > 8) { movedDuringDrag.current = true; if (longPressTimer.current !== null) { window.clearTimeout(longPressTimer.current); longPressTimer.current = null; } }
    if (pet.phase === "holding" || pet.phase === "resisting") {
      const outward = dragging === "user" ? Math.max(0, dx) : Math.max(0, -dx);
      setPull(dx);
      if (outward > 8 && pet.phase === "holding") setPet(current => { if (current.phase !== "holding") return current; const next = { ...current, phase: "resisting" as Phase }; kvSet(STATE_KEY, JSON.stringify(next)); return next; });
    } else setPull(dx);
  };
  const onPetPointerUp = (who: "user" | "role", event: React.PointerEvent<HTMLButtonElement>) => {
    if (longPressTimer.current !== null) { window.clearTimeout(longPressTimer.current); longPressTimer.current = null; }
    if (pet.phase === "holding" || pet.phase === "resisting") {
      const outward = who === "user" ? Math.max(0, pull) : Math.max(0, -pull);
      if (outward >= 82) { recordInteraction("separate"); setSeparatedAt(Date.now()); persist({ ...pet, phase: "idle", action: null, roleMood: "sad", userMood: "angry", showApology: false, lastInteractionAt: Date.now() }); setMenu(null); }
      else if (pet.phase === "resisting") persist({ ...pet, phase: "holding", action: "hand" });
    } else if (movedDuringDrag.current && !longPressed.current) {
      const selector = who === "user" ? ".dual-pet-person.role" : ".dual-pet-person.user";
      const partner = document.querySelector<HTMLElement>(selector);
      const ownRect = event.currentTarget.getBoundingClientRect(); const partnerRect = partner?.getBoundingClientRect();
      const touching = Boolean(partnerRect && Math.abs((ownRect.left + ownRect.width / 2) - (partnerRect.left + partnerRect.width / 2)) < 70);
      if (touching) { recordInteraction("hand"); persist({ ...pet, phase: "holding", action: "hand", lastInteractionAt: Date.now() }); setPetOffsets({ user: 0, role: 0 }); }
      else setPetOffsets(current => ({ ...current, [who]: Math.max(-window.innerWidth + 106, Math.min(window.innerWidth - 106, current[who] + pull)) }));
    }
    dragStart.current = null; setDragging(null); setPull(0);
  };
  const onPetPointerCancel = () => {
    if (longPressTimer.current !== null) { window.clearTimeout(longPressTimer.current); longPressTimer.current = null; }
    if (pet.phase === "resisting") persist({ ...pet, phase: "holding", action: "hand" });
    dragStart.current = null; setDragging(null); setPull(0); longPressed.current = false;
  };
  if (!settings.enabled || nativeOverlayActive) return null;
  const interactionTop = settings.interactionPosition === "top" || (settings.interactionPosition === "auto" && typeof window !== "undefined" && window.innerWidth < 700);
  const tapPet = (who: "user" | "role", event: React.MouseEvent<HTMLButtonElement>) => {
    if (collapsed) return;
    if (movedDuringDrag.current) { movedDuringDrag.current = false; return; }
    if (longPressed.current) { longPressed.current = false; return; }
    if (who === "role") speakAsRole();
    const rect = event.currentTarget.getBoundingClientRect();
    const touchedHead = event.clientY < rect.top + rect.height * 0.68;
    setPet(current => {
      const next = who === "user"
        ? { ...current, userMood: (touchedHead ? "happy" : "neutral") as Mood }
        : { ...current, roleMood: (touchedHead ? "shy" : "happy") as Mood, affection: clamp(current.affection + 1), lastMoodAt: Date.now() };
      kvSet(STATE_KEY, JSON.stringify(next));
      return next;
    });
  };
  const onRecallDown = (event: React.PointerEvent<HTMLButtonElement>) => { event.currentTarget.setPointerCapture(event.pointerId); recallTimer.current=window.setTimeout(()=>setCollapsed(false),650); };
  const onRecallEnd = () => { if(recallTimer.current!==null){window.clearTimeout(recallTimer.current);recallTimer.current=null;} };
  const sharedProps = (who: "user" | "role") => ({
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => onPetPointerDown(who, event),
    onPointerMove: onPetPointerMove,
    onPointerUp: (event: React.PointerEvent<HTMLButtonElement>) => onPetPointerUp(who, event),
    onPointerCancel: onPetPointerCancel,
  });
  const inContact = ["approach", "interaction", "holding", "resisting"].includes(pet.phase);
  const gap = !inContact ? 0
    : pet.phase === "holding" || pet.phase === "resisting" ? -14
    : pet.phase === "approach" ? 18
    : pet.action === "kiss" ? -30
    : pet.action === "hug" ? -33
    : 6;
  const roleLeft = inContact ? `calc(50% - ${PET_SPRITE + gap / 2}px)` : "10px";
  const userLeft = inContact ? `calc(50% + ${gap / 2}px)` : "calc(100% - 106px)";
  const separated = separatedAt > 0;
  const showHeartLink = separated || pet.phase === "holding" || pet.phase === "resisting";
  const heartWidth = separated ? "min(58vw, 260px)" : `${Math.max(20, 18 + Math.abs(pull) * 1.65)}px`;
  if (collapsed) return <div className="dual-pet-root collapsed-orb-root"><button className="dual-pet-recall-orb" aria-label="长按召回桌宠" onPointerDown={onRecallDown} onPointerUp={onRecallEnd} onPointerCancel={onRecallEnd}><span>♡</span></button></div>;
  return (
    <div className={`dual-pet-root ${collapsed ? "collapsed" : ""} ${inContact && interactionTop ? "interaction-top" : "interaction-bottom"} ${showHeartLink ? "has-heart-link" : ""} ${separated ? "separated" : ""}`} style={{ opacity: settings.opacity, transform: `scale(${settings.scale})` } as React.CSSProperties}>
      {pet.showApology && <div className="dual-pet-apology"><span>TA 想和你和好</span><button onClick={acceptMakeup}>接受和好</button><button onClick={() => persist({ ...pet, phase: "idle", action: null, showApology: false })}>再等等</button></div>}
      {showHeartLink && <div className={`dual-pet-heart-link ${separated ? "broken" : pet.phase === "resisting" ? "stretching" : "holding"}`} style={{ width: heartWidth }} aria-hidden="true">
        <svg viewBox="0 0 100 46" preserveAspectRatio="none">
          <defs><linearGradient id="dual-pet-heart-jelly" x1="0" x2="1"><stop offset="0" stopColor="#f3aec8" stopOpacity=".4" /><stop offset=".5" stopColor="#ec7fa8" /><stop offset="1" stopColor="#f3aec8" stopOpacity=".4" /></linearGradient></defs>
          <path d="M1 24 C20 8 35 40 50 24 C65 8 80 40 99 24" fill="none" stroke="url(#dual-pet-heart-jelly)" strokeWidth="4.5" strokeLinecap="round" />
          <path d="M2 22 C20 12 35 36 50 22 C65 10 80 36 98 22" fill="none" stroke="#fff" strokeOpacity=".45" strokeWidth="1.2" strokeLinecap="round" />
        </svg>
        <span className="dual-pet-heart-link-heart">♥</span>
      </div>}
      <button {...sharedProps("user")} className={`dual-pet-person user ${pet.userMood} ${pet.phase} ${pet.action ?? ""} ${collapsed ? "collapsed" : ""}`} style={{ left: userLeft, right: "auto", translate: `${petOffsets.user + (dragging === "user" ? pull : 0)}px 0` }} onClick={event => tapPet("user", event)} aria-label="我的小人">
        <div className="dual-pet-layers">
          <div className="dual-pet-body-layer"><img className="dual-pet-layer" src={partSrc(settings.userPalette, "clothing", settings.userParts.clothing)!} alt="" draggable={false}/></div>
          <div className="dual-pet-head-layer">{(["hair", "features", "accessory"] as const).map(key => { const src = key === "hair" ? (avatarData.userHair || partSrc(settings.userPalette, key, settings.userParts[key])) : partSrc(settings.userPalette, key, settings.userParts[key]); return <span key={key} className="dual-pet-part-stack">{src ? <img className={`dual-pet-layer part-${key}`} src={src} alt="" draggable={false}/> : null}{key === "features" && avatarData.userExpression ? <img className="dual-pet-layer dual-pet-expression" src={avatarData.userExpression} alt="" draggable={false}/> : null}</span>; })}</div>
          <svg className="dual-pet-arm-overlay" viewBox="0 0 96 96" aria-hidden="true">
            <path className="pet-arm-inward" d={pet.phase === "interaction" && pet.action === "hug" ? "M67 66 C82 67 84 82 68 83 C57 84 52 78 47 75" : pet.phase === "argument" && pet.action === "bonk" && pet.userMood === "sad" ? "M67 66 C83 58 81 39 68 29" : "M67 66 C75 66 83 70 91 78"}/>
            <path className="pet-arm-outer" d={pet.phase === "interaction" && pet.action === "hug" ? "M29 66 C14 67 12 82 28 83 C39 84 44 78 49 75" : pet.phase === "argument" && pet.action === "bonk" && pet.userMood === "sad" ? "M29 66 C13 58 15 39 28 29" : "M29 66 C21 68 15 73 9 80"}/>
            <circle className="pet-hand-inward" cx={pet.phase === "interaction" && pet.action === "hug" ? 47 : pet.phase === "argument" && pet.action === "bonk" && pet.userMood === "sad" ? 68 : 91} cy={pet.phase === "interaction" && pet.action === "hug" ? 75 : pet.phase === "argument" && pet.action === "bonk" && pet.userMood === "sad" ? 29 : 78} r="4"/>
            <circle className="pet-hand-outer" cx={pet.phase === "interaction" && pet.action === "hug" ? 49 : pet.phase === "argument" && pet.action === "bonk" && pet.userMood === "sad" ? 28 : 9} cy={pet.phase === "interaction" && pet.action === "hug" ? 75 : pet.phase === "argument" && pet.action === "bonk" && pet.userMood === "sad" ? 29 : 80} r="4"/>
          </svg>
        </div>
      </button>
      <button {...sharedProps("role")} className={`dual-pet-person role ${pet.roleMood} ${pet.phase} ${pet.action ?? ""} ${collapsed ? "collapsed" : ""}`} style={{ left: roleLeft, right: "auto", translate: `${petOffsets.role + (dragging === "role" ? pull : 0)}px 0` }} onClick={event => tapPet("role", event)} aria-label="角色小人">
        <div className="dual-pet-layers">
          <div className="dual-pet-body-layer"><img className="dual-pet-layer" src={partSrc(settings.rolePalette, "clothing", settings.roleParts.clothing)!} alt="" draggable={false}/></div>
          <div className="dual-pet-head-layer">{(["hair", "features", "accessory"] as const).map(key => { const src = key === "hair" ? (avatarData.roleHair || partSrc(settings.rolePalette, key, settings.roleParts[key])) : partSrc(settings.rolePalette, key, settings.roleParts[key]); return <span key={key} className="dual-pet-part-stack">{src ? <img className={`dual-pet-layer part-${key}`} src={src} alt="" draggable={false}/> : null}{key === "features" && avatarData.roleExpression ? <img className="dual-pet-layer dual-pet-expression" src={avatarData.roleExpression} alt="" draggable={false}/> : null}</span>; })}</div>
          <svg className="dual-pet-arm-overlay" viewBox="0 0 96 96" aria-hidden="true">
            <path className="pet-arm-inward" d={pet.phase === "interaction" && pet.action === "hug" ? "M67 66 C82 67 84 82 68 83 C57 84 52 78 47 75" : "M67 66 C75 66 83 70 91 78"}/>
            <path className="pet-arm-outer" d={pet.phase === "interaction" && pet.action === "hug" ? "M29 66 C14 67 12 82 28 83 C39 84 44 78 49 75" : "M29 66 C21 68 15 73 9 80"}/>
            <circle className="pet-hand-inward" cx={pet.phase === "interaction" && pet.action === "hug" ? 47 : 91} cy={pet.phase === "interaction" && pet.action === "hug" ? 75 : 78} r="4"/>
            <circle className="pet-hand-outer" cx={pet.phase === "interaction" && pet.action === "hug" ? 49 : 9} cy={pet.phase === "interaction" && pet.action === "hug" ? 75 : 80} r="4"/>
          </svg>
        </div>{roleBubble && <div className="dual-pet-speech-bubble">{roleBubble}<i /></div>}
      </button>
      {menu === "role" && <><button className="dual-pet-menu-backdrop" aria-label="关闭菜单" onClick={() => setMenu(null)} /><div className="dual-pet-wheel role-wheel" onPointerDown={event => event.stopPropagation()}>{ACTIONS.map(({ id: actionId, label, icon: Icon }) => <button key={actionId} onClick={() => runAction(actionId)}><Icon size={17}/><span>{label}</span></button>)}{settings.collapseActionEnabled && <button onClick={() => { setMenu(null); setCollapsed(true); }}><span>♡</span><span>收起桌宠</span></button>}</div></>}
      {menu === "user" && <><button className="dual-pet-menu-backdrop" aria-label="关闭菜单" onClick={() => setMenu(null)} /><div className="dual-pet-wheel user-wheel" onPointerDown={event => event.stopPropagation()}>{MOODS.map(mood => <button key={mood} onClick={() => setMood(mood)}><Smile size={16}/><span>{moodText[mood]}</span></button>)}</div></>}
      {separated && <div className="dual-pet-action-label sad">不要分开嘛…</div>}
      {!separated && pet.phase === "argument" && <div className="dual-pet-action-label">哼！才不理你</div>}
      {!separated && pet.phase === "apology" && <div className="dual-pet-action-label">滑跪求和中…</div>}
      {!separated && pet.phase === "interaction" && <div className="dual-pet-action-label">{pet.action === "kiss" ? "啵啵！" : pet.action === "hug" ? "抱紧紧" : pet.action === "pat" ? "摸摸头" : pet.action === "makeup" ? "疯狂求和…" : "互动中"}</div>}
      {!separated && pet.phase === "holding" && <div className="dual-pet-pull-zone"><span style={{ transform: `scaleX(${1 + pull / 65})` }}>♡</span><small>{Math.abs(pull) > 8 ? "再用力一点…" : "牵着手，不想放开"}</small></div>}
      {!separated && pet.phase === "resisting" && <div className="dual-pet-pull-zone resisting"><span style={{ transform: `scaleX(${1 + pull / 45})` }}>♡</span><small>{Math.abs(pull) >= 82 ? "快分开了！" : "TA 正拉着你的手…"}</small></div>}
      <span className="dual-pet-sparkle"><Sparkles size={12}/></span>
    </div>
  );
}
