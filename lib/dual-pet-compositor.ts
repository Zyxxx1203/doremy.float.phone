"use client";

import type { PetColors, PetParts } from "@/lib/dual-pet-settings";

const EXPRESSION_ATLAS = "/dual-pet/expressions/expressions-atlas.webp";
const HAIR_REF = [255, 177, 188] as const;
const SKIN_REF = [253, 245, 243] as const;
const LINE_REF = [17, 7, 23] as const;
const WHITE_REF = [255, 255, 255] as const;
const CLOTH_SKIN = [247, 217, 196] as const;
// Existing clothing assets were colored with these two flat colors. We reuse
// them as masks, so no new clothing art is needed when the palette changes.
const CLOTHING_PALETTE: { main: string; accent: string }[] = [
  { main: "#f4eadb", accent: "#c9798e" }, { main: "#dfe8f5", accent: "#7c8fb5" },
  { main: "#efd6dc", accent: "#c9798e" }, { main: "#dcebe0", accent: "#7fa886" },
  { main: "#e7dff2", accent: "#9b7bc4" }, { main: "#4e5568", accent: "#e0a84e" },
  { main: "#f4eadb", accent: "#6b7b9e" }, { main: "#dfe8f5", accent: "#c9798e" },
  { main: "#efd6dc", accent: "#9b7bc4" }, { main: "#dcebe0", accent: "#c9798e" },
  { main: "#e7dff2", accent: "#7c8fb5" }, { main: "#4e5568", accent: "#d77f9e" },
];

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)];
}
function luma(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function dist(rgb: readonly number[], ref: readonly number[]): number {
  return Math.hypot(rgb[0] - ref[0], rgb[1] - ref[1], rgb[2] - ref[2]);
}
function tint(base: readonly number[], rgb: readonly number[], ref: readonly number[]): [number, number, number] {
  const factor = Math.max(0.55, Math.min(1.35, luma(rgb[0], rgb[1], rgb[2]) / Math.max(1, luma(ref[0], ref[1], ref[2]))));
  return [base[0] * factor, base[1] * factor, base[2] * factor].map(v => Math.max(0, Math.min(255, Math.round(v)))) as [number, number, number];
}
function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(src));
    image.src = src;
  });
}
function canvasOf(size = 384): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas 2D unavailable");
  return [canvas, context];
}
function dataUrl(canvas: HTMLCanvasElement): string {
  return canvas.toDataURL("image/png");
}
function expressionTiles(mood: string): number[] {
  if (mood === "shy") return [0];
  if (mood === "angry") return [1];
  if (mood === "sad" || mood === "hurt") return [2, 3, 4];
  if (mood === "happy") return [5, 6, 7];
  return [];
}

/** Recolor the hair fill and skin fill independently; the line art and white
 *  highlights remain on top so dark hair does not lose its detail. */
async function composeHair(src: string, colors: PetColors): Promise<string> {
  const image = await loadImage(src);
  const [canvas, context] = canvasOf();
  context.drawImage(image, 0, 0, 384, 384);
  const frame = context.getImageData(0, 0, 384, 384);
  const pixels = frame.data;
  const hair = hexToRgb(colors.hair);
  const skin = hexToRgb(colors.skin);
  for (let index = 0; index < pixels.length; index += 4) {
    if (pixels[index + 3] === 0) continue;
    const rgb = [pixels[index], pixels[index + 1], pixels[index + 2]] as const;
    const dHair = dist(rgb, HAIR_REF);
    const dSkin = dist(rgb, SKIN_REF);
    const dLine = dist(rgb, LINE_REF);
    const dWhite = dist(rgb, WHITE_REF);
    const min = Math.min(dHair, dSkin, dLine, dWhite);
    let next: [number, number, number];
    if (min === dLine) next = [43, 39, 51];
    else if (min === dHair) next = tint(hair, rgb, HAIR_REF);
    else if (min === dSkin) next = tint(skin, rgb, SKIN_REF);
    else next = [255, 250, 252];
    pixels[index] = next[0]; pixels[index + 1] = next[1]; pixels[index + 2] = next[2];
  }
  context.putImageData(frame, 0, 0);
  return dataUrl(canvas);
}

/** The clothing art is flat-colored; classify the old main/accent/skin colors
 *  and replace them with the selected outfit slots. The lower-body part of the
 *  main color becomes the secondary slot. */
async function composeClothing(src: string, id: string, colors: PetColors): Promise<string> {
  const image = await loadImage(src);
  const [canvas, context] = canvasOf();
  context.drawImage(image, 0, 0, 384, 384);
  const frame = context.getImageData(0, 0, 384, 384);
  const pixels = frame.data;
  const source = CLOTHING_PALETTE[(Number(id) - 1) % CLOTHING_PALETTE.length] ?? CLOTHING_PALETTE[0];
  const main = hexToRgb(source.main);
  const accent = hexToRgb(source.accent);
  const mainColor = hexToRgb(colors.outfitMain);
  const secondaryColor = hexToRgb(colors.outfitSecondary);
  const accentColor = hexToRgb(colors.outfitAccent);
  const skin = hexToRgb(colors.skin);
  for (let index = 0; index < pixels.length; index += 4) {
    if (pixels[index + 3] === 0) continue;
    const rgb = [pixels[index], pixels[index + 1], pixels[index + 2]] as const;
    const y = Math.floor((index / 4) / 384);
    const dMain = dist(rgb, main);
    const dAccent = dist(rgb, accent);
    const dSkin = dist(rgb, CLOTH_SKIN);
    let next: [number, number, number] | null = null;
    if (dSkin < 26 && dSkin <= dMain + 2 && dSkin <= dAccent + 2) next = tint(skin, rgb, CLOTH_SKIN);
    else if (dAccent < 36 && dAccent <= dMain) next = tint(accentColor, rgb, accent);
    else if (dMain < 36) next = tint(y >= 330 ? secondaryColor : mainColor, rgb, main);
    if (next) { pixels[index] = next[0]; pixels[index + 1] = next[1]; pixels[index + 2] = next[2]; }
  }
  context.putImageData(frame, 0, 0);
  return dataUrl(canvas);
}

/** Replace the colored iris pixels inside the two eye boxes. Black pupils,
 *  eyeliner and white catchlights are preserved. */
async function composeFeatures(src: string, colors: PetColors): Promise<string> {
  const image = await loadImage(src);
  const [canvas, context] = canvasOf();
  context.drawImage(image, 0, 0, 384, 384);
  const frame = context.getImageData(0, 0, 384, 384);
  const pixels = frame.data;
  const eye = hexToRgb(colors.eyes);
  for (let index = 0; index < pixels.length; index += 4) {
    if (pixels[index + 3] === 0) continue;
    const p = index / 4;
    const x = p % 384;
    const y = Math.floor(p / 384);
    const inEyes = (x > 75 && x < 160 && y > 175 && y < 270) || (x > 224 && x < 309 && y > 175 && y < 270);
    if (!inEyes) continue;
    const r = pixels[index], g = pixels[index + 1], b = pixels[index + 2];
    const saturation = Math.max(r, g, b) - Math.min(r, g, b);
    if (saturation < 28 || luma(r, g, b) < 32) continue;
    const next = tint(eye, [r, g, b], [r, g, b]);
    pixels[index] = next[0]; pixels[index + 1] = next[1]; pixels[index + 2] = next[2];
  }
  context.putImageData(frame, 0, 0);
  return dataUrl(canvas);
}

async function composeExpression(mood: string): Promise<string> {
  const tiles = expressionTiles(mood);
  if (!tiles.length) return "";
  const index = tiles[Math.floor(Math.random() * tiles.length)];
  const atlas = await loadImage(EXPRESSION_ATLAS);
  const [canvas, context] = canvasOf();
  const tileWidth = atlas.naturalWidth / 4;
  const tileHeight = atlas.naturalHeight / 2;
  context.drawImage(atlas, (index % 4) * tileWidth, Math.floor(index / 4) * tileHeight, tileWidth, tileHeight, 0, 0, 384, 384);
  return dataUrl(canvas);
}

async function composeAccessory(src: string | null): Promise<string> {
  if (!src) return "";
  const image = await loadImage(src);
  const [canvas, context] = canvasOf();
  context.drawImage(image, 0, 0, 384, 384);
  return dataUrl(canvas);
}

export type ComposedPet = {
  hair: string; features: string; clothing: string; accessory: string; expression: string; avatar: string;
};

export async function composePet(palette: string, parts: PetParts, colors: PetColors, mood: string): Promise<ComposedPet> {
  const src = (key: "hair" | "features" | "clothing" | "accessory") =>
    key === "accessory" && parts.accessory === "00" ? null : `/dual-pet/parts/a/${key === "hair" ? "hair" : key === "features" ? "feat" : key === "clothing" ? "cloth" : "acc"}-${parts[key]}.png`;
  const [hair, features, clothing, accessory, expression] = await Promise.all([
    composeHair(src("hair")!, colors),
    composeFeatures(src("features")!, colors),
    composeClothing(src("clothing")!, parts.clothing, colors),
    composeAccessory(src("accessory")),
    composeExpression(mood),
  ]);
  const [canvas, context] = canvasOf();
  // Native receives a single flattened bitmap. Order matches the web:
  // accessory > clothing > expression > features > hair.
  const layers = [hair, features, expression, clothing, accessory].filter(Boolean);
  for (const layer of layers) {
    const image = await loadImage(layer);
    context.drawImage(image, 0, 0, 384, 384);
  }
  return { hair, features, clothing, accessory, expression, avatar: dataUrl(canvas) };
}
