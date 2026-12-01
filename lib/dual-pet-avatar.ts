"use client";

export type PetAppearance = {
  body: "soft" | "round" | "slim";
  hair: "short" | "long" | "bob" | "twin" | "curly" | "bun";
  hairColor: string;
  skinColor: string;
  eye: "round" | "cat" | "sleepy" | "sparkle";
  eyeColor: string;
  top: "tee" | "hoodie" | "shirt" | "sweater" | "dress";
  topColor: string;
  bottom: "pants" | "shorts" | "skirt";
  bottomColor: string;
  shoes: "sneakers" | "boots" | "maryjane";
  shoeColor: string;
  accessory: "none" | "glasses" | "hairpin" | "cap";
};
export const DEFAULT_PET_APPEARANCE: PetAppearance = {
  body: "soft", hair: "short", hairColor: "#49352f", skinColor: "#f7c9ad",
  eye: "round", eyeColor: "#493b38", top: "hoodie", topColor: "#a9b8d9",
  bottom: "pants", bottomColor: "#596783", shoes: "sneakers", shoeColor: "#f5eee5", accessory: "none",
};
export const PET_OPTIONS = {
  body: [["soft","軟萌"],["round","圓乎乎"],["slim","纖細"]],
  hair: [["short","清爽短发"],["long","披肩长发"],["bob","齐肩短发"],["twin","双马尾"],["curly","卷卷发"],["bun","丸子头"]],
  eye: [["round","圆眼"],["cat","猫系眼"],["sleepy","慵懒眼"],["sparkle","星星眼"]],
  top: [["tee","T恤"],["hoodie","连帽卫衣"],["shirt","衬衫"],["sweater","针织衫"],["dress","连衣裙"]],
  bottom: [["pants","长裤"],["shorts","短裤"],["skirt","半身裙"]],
  shoes: [["sneakers","运动鞋"],["boots","短靴"],["maryjane","玛丽珍鞋"]],
  accessory: [["none","无"],["glasses","眼镜"],["hairpin","发夹"],["cap","帽子"]],
} as const;
export const PET_PALETTE = ["#49352f","#2f3548","#b66b55","#e7a7b7","#d9b56c","#a9b8d9","#8da88b","#f2eee7","#8b78a8","#cf765f","#6e9aa0","#343434"];
