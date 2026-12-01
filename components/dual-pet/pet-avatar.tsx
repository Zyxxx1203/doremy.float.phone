"use client";

import type { PetAppearance } from "@/lib/dual-pet-avatar";

type Props = { appearance: PetAppearance; mood?: string; phase?: string; action?: string; className?: string };
export function PetAvatar({ appearance: a, mood = "neutral", phase = "idle", action = "", className = "" }: Props) {
  const eyeY = mood === "tired" ? 62 : 59;
  const closed = ["tired","sad"].includes(mood) || phase === "apology";
  const hair = (() => {
    switch (a.hair) {
      case "long": return <path d="M27 52 Q17 17 48 12 Q81 10 79 49 L82 111 Q69 121 64 94 L62 48 Q49 35 34 48 L33 100 Q19 112 17 89Z" fill={a.hairColor}/>;
      case "bob": return <path d="M24 53 Q17 14 49 12 Q83 12 76 57 L74 83 Q64 94 61 69 L35 69 L31 87 L22 78Z" fill={a.hairColor}/>;
      case "twin": return <><path d="M24 48 Q10 63 18 94 Q31 100 33 71 M72 48 Q88 63 80 94 Q67 100 65 71" fill="none" stroke={a.hairColor} strokeWidth="12" strokeLinecap="round"/><path d="M23 50 Q19 13 49 12 Q80 12 76 51 L68 63 L31 63Z" fill={a.hairColor}/></>;
      case "curly": return <path d="M24 54 Q12 42 22 31 Q17 17 34 18 Q42 5 54 16 Q72 8 77 27 Q89 39 75 55 L68 67 L30 67Z" fill={a.hairColor}/>;
      case "bun": return <><circle cx="66" cy="17" r="13" fill={a.hairColor}/><path d="M23 54 Q17 14 49 12 Q80 12 76 53 L66 67 L31 67Z" fill={a.hairColor}/></>;
      default: return <path d="M23 55 Q17 14 49 12 Q81 12 76 53 L67 66 L31 66Z" fill={a.hairColor}/>;
    }
  })();
  return <svg className={className} viewBox="0 0 100 150" role="img" aria-label="桌宠形象" xmlns="http://www.w3.org/2000/svg">
    <ellipse cx="50" cy="143" rx="27" ry="5" fill="#29212a" opacity=".12"/>
    <g className={`pet-avatar-body ${phase} ${action}`}>
      {a.hair === "long" && <path d="M29 47 Q15 75 24 105 L35 109 L39 64 M70 47 Q85 74 76 105 L65 109 L61 64" fill={a.hairColor}/>}
      <path d={a.body === "slim" ? "M35 84 Q50 77 65 84 L68 124 L32 124Z" : a.body === "round" ? "M29 83 Q50 75 71 83 Q78 111 70 125 L30 125 Q22 108 29 83Z" : "M31 83 Q50 76 69 83 Q74 111 67 125 L33 125 Q26 110 31 83Z"} fill={a.topColor} stroke="#473a39" strokeOpacity=".12" strokeWidth="1.5"/>
      {a.top === "hoodie" && <><path d="M36 84 Q50 69 64 84 L60 96 Q50 91 40 96Z" fill={a.topColor} stroke="#ffffff" strokeOpacity=".35" strokeWidth="2"/><path d="M50 94 L50 112" stroke="#ffffff" strokeOpacity=".45" strokeWidth="2"/></>}
      {a.top === "shirt" && <path d="M42 82 L50 94 L58 82 L55 110 L45 110Z" fill="#fff" opacity=".75"/>}
      {a.top === "dress" && <path d="M32 105 Q50 112 68 105 L76 132 L24 132Z" fill={a.topColor}/>}
      {a.bottom !== "skirt" && <><path d="M33 119 L49 119 L47 139 L34 139Z" fill={a.bottomColor}/><path d="M51 119 L67 119 L66 139 L53 139Z" fill={a.bottomColor}/></>}
      {a.bottom === "skirt" && <path d="M31 116 Q50 124 69 116 L76 137 L24 137Z" fill={a.bottomColor}/>}
      <path d="M29 88 Q19 92 23 112" stroke={a.skinColor} strokeWidth="9" strokeLinecap="round"/><path d="M71 88 Q81 92 77 112" stroke={a.skinColor} strokeWidth="9" strokeLinecap="round"/>
      <path d="M32 137 L46 137" stroke={a.shoeColor} strokeWidth="9" strokeLinecap="round"/><path d="M54 137 L68 137" stroke={a.shoeColor} strokeWidth="9" strokeLinecap="round"/>
      <path d="M23 43 Q20 20 49 18 Q79 18 77 45 Q77 78 50 82 Q23 78 23 43Z" fill={a.skinColor}/>
      {hair}
      {closed ? <path d={`M35 ${eyeY} q5 4 10 0 M56 ${eyeY} q5 4 10 0`} fill="none" stroke={a.eyeColor} strokeWidth="2.5" strokeLinecap="round"/> : <g fill={a.eyeColor}><ellipse cx="40" cy={eyeY} rx="3.4" ry={a.eye === "sleepy" ? 2 : 4.5}/><ellipse cx="60" cy={eyeY} rx="3.4" ry={a.eye === "sleepy" ? 2 : 4.5}/>{a.eye === "sparkle" && <g fill="#fff"><circle cx="41" cy={eyeY-1} r="1.5"/><circle cx="61" cy={eyeY-1} r="1.5"/></g>}</g>}
      {a.eye === "cat" && <path d="M33 56 L37 52 M63 52 L67 56" stroke={a.eyeColor} strokeWidth="2" strokeLinecap="round"/>}
      {mood === "angry" ? <path d="M42 72 L58 70" stroke="#a94f50" strokeWidth="2.5" strokeLinecap="round"/> : mood === "sad" || mood === "hurt" ? <path d="M43 74 Q50 68 57 74" fill="none" stroke="#a94f50" strokeWidth="2"/> : <path d="M44 70 Q50 77 56 70" fill="none" stroke="#a94f50" strokeWidth="2" strokeLinecap="round"/>}
      {["shy","happy","hurt"].includes(mood) && <g fill="#e98e91" opacity=".65"><ellipse cx="31" cy="68" rx="5" ry="2.5"/><ellipse cx="69" cy="68" rx="5" ry="2.5"/></g>}
      {a.accessory === "glasses" && <g fill="none" stroke="#49352f" strokeWidth="2"><circle cx="40" cy="60" r="8"/><circle cx="60" cy="60" r="8"/><path d="M48 60 H52"/></g>}
      {a.accessory === "hairpin" && <path d="M65 27 l9 5" stroke="#f4c86a" strokeWidth="4" strokeLinecap="round"/>}
      {a.accessory === "cap" && <path d="M21 34 Q50 1 79 34 L82 39 L18 39Z" fill={a.topColor}/>}
    </g>
    {phase === "interaction" && action === "kiss" && <text x="76" y="25" fontSize="18" fill="#ed7d9a">♥</text>}
    {phase === "apology" && <text x="75" y="24" fontSize="14" fill="#8d83b8">✦</text>}
  </svg>;
}
