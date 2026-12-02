"use client";

import { kvGet, kvSet } from "@/lib/kv-db";
import { DEFAULT_PET_APPEARANCE, type PetAppearance } from "@/lib/dual-pet-avatar";

export type PetParts = { hair: string; features: string; clothing: string; accessory: string };
export type PetColors = { skin: string; hair: string; eyes: string; outfitMain: string; outfitSecondary: string; outfitAccent: string };
export type PetPalette = "a" | "b";
export type DualPetSettings = {
  enabled: boolean; scale: number; opacity: number; showAffection: boolean; collapseActionEnabled: boolean;
  interactionPosition: "auto" | "top" | "bottom"; userLabel: string; roleLabel: string;
  userAppearance: PetAppearance; roleAppearance: PetAppearance; userAvatarRef?: string; roleAvatarRef?: string;
  userParts: PetParts; roleParts: PetParts; userPalette: PetPalette; rolePalette: PetPalette;
  userColors: PetColors; roleColors: PetColors;
  allowAutonomousInteractions: boolean; interactionFrequency: "low" | "normal" | "high";
};
export const PET_PART_LIMITS = { hair: 20, features: 8, clothing: 12, accessory: 10 } as const;
export const DEFAULT_USER_PARTS: PetParts = { hair: "01", features: "04", clothing: "01", accessory: "00" };
export const DEFAULT_ROLE_PARTS: PetParts = { hair: "09", features: "02", clothing: "08", accessory: "03" };
export const DEFAULT_USER_COLORS: PetColors = { skin: "#f7d9c4", hair: "#6f4a3a", eyes: "#5f9e6e", outfitMain: "#f4eadb", outfitSecondary: "#dfe8f5", outfitAccent: "#c9798e" };
export const DEFAULT_ROLE_COLORS: PetColors = { skin: "#f7d9c4", hair: "#6f4a3a", eyes: "#7a4b35", outfitMain: "#dfe8f5", outfitSecondary: "#ffffff", outfitAccent: "#d77f9e" };
const KEY = "ai_phone_dual_pet_settings_v1";
export const DEFAULT_DUAL_PET_SETTINGS: DualPetSettings = {
  enabled: false, scale: 1, opacity: 1, showAffection: false, collapseActionEnabled: true, interactionPosition: "auto",
  userLabel: "我", roleLabel: "TA", userAppearance: { ...DEFAULT_PET_APPEARANCE },
  roleAppearance: { ...DEFAULT_PET_APPEARANCE, hair: "long", hairColor: "#2f3548", top: "shirt", topColor: "#8da88b" },
  userParts: { ...DEFAULT_USER_PARTS }, roleParts: { ...DEFAULT_ROLE_PARTS },
  userPalette: "a", rolePalette: "a",
  userColors: { ...DEFAULT_USER_COLORS }, roleColors: { ...DEFAULT_ROLE_COLORS },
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
function normalizePart(value: unknown, max: number, fallback: string): string {
  const raw = String(value ?? "").trim();
  if (raw === "00" && max > 0) return "00";
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max) return fallback;
  return String(n).padStart(2, "0");
}
function normalizeParts(value: unknown, fallback: PetParts): PetParts {
  const input = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    hair: normalizePart(input.hair, PET_PART_LIMITS.hair, fallback.hair),
    features: normalizePart(input.features, PET_PART_LIMITS.features, fallback.features),
    clothing: normalizePart(input.clothing, PET_PART_LIMITS.clothing, fallback.clothing),
    accessory: normalizePart(input.accessory, PET_PART_LIMITS.accessory, fallback.accessory),
  };
}
function normalizePalette(value: unknown, fallback: PetPalette): PetPalette {
  return value === "b" ? "b" : value === "a" ? "a" : fallback;
}
function normalizeColors(value: unknown, fallback: PetColors, legacyHair?: unknown): PetColors {
  const input = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const result = { ...fallback };
  (Object.keys(result) as (keyof PetColors)[]).forEach(key => {
    const candidate = input[key];
    if (typeof candidate === "string" && /^#[0-9a-f]{6}$/i.test(candidate)) result[key] = candidate;
  });
  if (!input.hair && typeof legacyHair === "string" && /^#[0-9a-f]{6}$/i.test(legacyHair)) result.hair = legacyHair;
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
      userParts: normalizeParts(value.userParts, DEFAULT_DUAL_PET_SETTINGS.userParts),
      roleParts: normalizeParts(value.roleParts, DEFAULT_DUAL_PET_SETTINGS.roleParts),
      userPalette: "a",
      rolePalette: "a",
      showAffection: false,
      collapseActionEnabled: value.collapseActionEnabled !== false,
      userColors: normalizeColors(value.userColors, DEFAULT_DUAL_PET_SETTINGS.userColors, (value as Record<string, unknown>).userHairColor),
      roleColors: normalizeColors(value.roleColors, DEFAULT_DUAL_PET_SETTINGS.roleColors, (value as Record<string, unknown>).roleHairColor),
      interactionPosition: ["auto","top","bottom"].includes(String(value.interactionPosition)) ? value.interactionPosition as DualPetSettings["interactionPosition"] : "auto",
      scale: Math.max(.75,Math.min(1.35,Number(value.scale)||1)), opacity: Math.max(.35,Math.min(1,Number(value.opacity)||1)),
      interactionFrequency: ["low","normal","high"].includes(String(value.interactionFrequency)) ? value.interactionFrequency as DualPetSettings["interactionFrequency"] : "normal",
    };
  } catch { return DEFAULT_DUAL_PET_SETTINGS; }
}
export function saveDualPetSettings(settings: DualPetSettings): DualPetSettings {
  const next: DualPetSettings = { ...DEFAULT_DUAL_PET_SETTINGS, ...settings,
    userAppearance: normalizeAppearance(settings.userAppearance, DEFAULT_DUAL_PET_SETTINGS.userAppearance),
    roleAppearance: normalizeAppearance(settings.roleAppearance, DEFAULT_DUAL_PET_SETTINGS.roleAppearance),
    userParts: normalizeParts(settings.userParts, DEFAULT_DUAL_PET_SETTINGS.userParts),
    roleParts: normalizeParts(settings.roleParts, DEFAULT_DUAL_PET_SETTINGS.roleParts),
    userPalette: "a",
    rolePalette: "a",
    userColors: normalizeColors(settings.userColors, DEFAULT_DUAL_PET_SETTINGS.userColors),
    roleColors: normalizeColors(settings.roleColors, DEFAULT_DUAL_PET_SETTINGS.roleColors) };
  if (typeof window !== "undefined") { kvSet(KEY,JSON.stringify(next)); window.dispatchEvent(new CustomEvent("dual-pet-settings-updated")); }
  return next;
}
export function subscribeDualPetSettings(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("dual-pet-settings-updated",listener);
  return () => window.removeEventListener("dual-pet-settings-updated",listener);
}
