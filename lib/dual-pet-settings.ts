"use client";

import { kvGet, kvSet } from "@/lib/kv-db";
import { DEFAULT_PET_APPEARANCE, type PetAppearance } from "@/lib/dual-pet-avatar";

export type DualPetSettings = {
  enabled: boolean; scale: number; opacity: number; showAffection: boolean;
  interactionPosition: "auto" | "top" | "bottom"; userLabel: string; roleLabel: string;
  userAppearance: PetAppearance; roleAppearance: PetAppearance; userAvatarRef?: string; roleAvatarRef?: string;
  allowAutonomousInteractions: boolean; interactionFrequency: "low" | "normal" | "high";
};
const KEY = "ai_phone_dual_pet_settings_v1";
export const DEFAULT_DUAL_PET_SETTINGS: DualPetSettings = {
  enabled: false, scale: 1, opacity: 1, showAffection: true, interactionPosition: "auto",
  userLabel: "我", roleLabel: "TA", userAppearance: { ...DEFAULT_PET_APPEARANCE },
  roleAppearance: { ...DEFAULT_PET_APPEARANCE, hair: "long", hairColor: "#2f3548", top: "shirt", topColor: "#8da88b" },
  allowAutonomousInteractions: true, interactionFrequency: "normal",
};
const enumValues: Record<string, string[]> = {
  body: ["soft","round","slim"],
  hair: ["crew","micro-fringe","comma","textured-crop","american-spike","side-part","curtain","wolf","long","wavy-long","curly","bob","short-bob","twin","high-ponytail","low-ponytail","bun","braids","hime"],
  eye: ["round","almond","cat","droopy","phoenix","sleepy","sparkle","smile"],
  brow: ["soft","straight","sharp","arched","drooped"],
  top: ["tee","hoodie","shirt","sweater","dress","suit","jacket","uniform","sports","cardigan","vest"],
  bottom: ["pants","shorts","skirt","wide-pants","jeans"],
  shoes: ["sneakers","boots","maryjane","loafers"],
  accessory: ["none","glasses","hairpin","cap","headphones","earrings","ribbon"],
};
const colorKeys = ["hairColor","skinColor","eyeColor","topColor","bottomColor","shoeColor"] as const;
function normalizeAppearance(value: unknown, fallback: PetAppearance): PetAppearance {
  const input = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const result = { ...fallback };
  for (const [key, allowed] of Object.entries(enumValues)) {
    const candidate = input[key];
    if (typeof candidate === "string" && allowed.includes(candidate)) (result as unknown as Record<string, unknown>)[key] = candidate;
  }
  for (const key of colorKeys) {
    const candidate = input[key];
    if (typeof candidate === "string" && /^#[0-9a-f]{6}$/i.test(candidate)) result[key] = candidate;
  }
  return result;
}
export function loadDualPetSettings(): DualPetSettings {
  if (typeof window === "undefined") return DEFAULT_DUAL_PET_SETTINGS;
  try {
    const raw = kvGet(KEY);
    if (!raw) return DEFAULT_DUAL_PET_SETTINGS;
    const value = JSON.parse(raw) as Partial<DualPetSettings>;
    return {
      ...DEFAULT_DUAL_PET_SETTINGS, ...value, enabled: value.enabled === true,
      userLabel: typeof value.userLabel === "string" ? value.userLabel.slice(0,8) : DEFAULT_DUAL_PET_SETTINGS.userLabel,
      roleLabel: typeof value.roleLabel === "string" ? value.roleLabel.slice(0,8) : DEFAULT_DUAL_PET_SETTINGS.roleLabel,
      userAppearance: normalizeAppearance(value.userAppearance, DEFAULT_DUAL_PET_SETTINGS.userAppearance),
      roleAppearance: normalizeAppearance(value.roleAppearance, DEFAULT_DUAL_PET_SETTINGS.roleAppearance),
      showAffection: value.showAffection !== false,
      interactionPosition: ["auto","top","bottom"].includes(String(value.interactionPosition)) ? value.interactionPosition as DualPetSettings["interactionPosition"] : "auto",
      scale: Math.max(.75,Math.min(1.35,Number(value.scale)||1)), opacity: Math.max(.35,Math.min(1,Number(value.opacity)||1)),
      interactionFrequency: ["low","normal","high"].includes(String(value.interactionFrequency)) ? value.interactionFrequency as DualPetSettings["interactionFrequency"] : "normal",
    };
  } catch { return DEFAULT_DUAL_PET_SETTINGS; }
}
export function saveDualPetSettings(settings: DualPetSettings): DualPetSettings {
  const next: DualPetSettings = { ...DEFAULT_DUAL_PET_SETTINGS, ...settings,
    userAppearance: normalizeAppearance(settings.userAppearance, DEFAULT_DUAL_PET_SETTINGS.userAppearance),
    roleAppearance: normalizeAppearance(settings.roleAppearance, DEFAULT_DUAL_PET_SETTINGS.roleAppearance) };
  if (typeof window !== "undefined") { kvSet(KEY,JSON.stringify(next)); window.dispatchEvent(new CustomEvent("dual-pet-settings-updated")); }
  return next;
}
export function subscribeDualPetSettings(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("dual-pet-settings-updated",listener);
  return () => window.removeEventListener("dual-pet-settings-updated",listener);
}
