"use client";

import type { PetAppearance } from "@/lib/dual-pet-avatar";
type Props = { appearance: PetAppearance; mood?: string; phase?: string; action?: string; className?: string };

export function PetAvatar({ appearance: a, mood = "neutral", phase = "idle", action = "", className = "" }: Props) {
  const closed = mood === "tired" || mood === "sad" || phase === "apology" || a.eye === "smile";
  const angry = mood === "angry";
  const sad = mood === "sad" || mood === "hurt";
  const happy = mood === "happy";
  const eyeY = 43;
  const longHair = ["long","wavy-long","wolf","hime","braids"].includes(a.hair);
  const twinHair = a.hair === "twin";
  const ponyHair = a.hair === "high-ponytail" || a.hair === "low-ponytail";
  const curlHair = ["curly","wavy-long"].includes(a.hair);
  const shortFringe = ["crew","american-spike","side-part","textured-crop"].includes(a.hair);
  const hairBack = (() => {
    switch (a.hair) {
      case "long": case "hime": return <path d="M13 48 Q5 13 32 7 Q58 -3 79 14 Q97 29 86 58 L87 91 Q78 98 69 83 L70 47 L30 47 L29 84 Q18 98 12 83Z" fill={a.hairColor}/>;
      case "wavy-long": return <path d="M13 46 Q4 16 31 7 Q59 -4 79 14 Q99 30 85 57 Q94 74 82 91 Q73 99 69 78 L70 48 L30 48 L29 80 Q17 100 11 83 Q5 67 15 57Z" fill={a.hairColor}/>;
      case "twin": return <><path d="M22 31 Q5 35 10 65 Q17 82 28 62 M78 31 Q95 35 90 65 Q83 82 72 62" fill="none" stroke={a.hairColor} strokeWidth="14" strokeLinecap="round"/><path d="M17 44 Q12 7 50 5 Q88 7 83 44 L74 57 L26 57Z" fill={a.hairColor}/></>;
      case "high-ponytail": return <><path d="M65 14 Q77 -4 91 9 Q91 25 75 29Z" fill={a.hairColor}/><path d="M15 47 Q10 10 50 6 Q89 9 85 47 L75 60 L25 60Z" fill={a.hairColor}/></>;
      case "low-ponytail": return <><path d="M78 47 Q99 56 91 79 Q82 91 73 76Z" fill={a.hairColor}/><path d="M15 47 Q10 10 50 6 Q89 9 85 47 L75 60 L25 60Z" fill={a.hairColor}/></>;
      case "bun": return <><circle cx="72" cy="9" r="14" fill={a.hairColor}/><path d="M15 47 Q10 10 50 6 Q89 9 85 47 L73 60 L27 60Z" fill={a.hairColor}/></>;
      case "braids": return <><path d="M20 40 Q10 57 18 79 L25 84 L28 48 M80 40 Q90 57 82 79 L75 84 L72 48" fill="none" stroke={a.hairColor} strokeWidth="9" strokeLinecap="round"/><path d="M15 47 Q10 10 50 6 Q89 9 85 47 L75 60 L25 60Z" fill={a.hairColor}/></>;
      case "curly": return <path d="M15 47 Q4 33 16 23 Q12 7 31 11 Q42 -2 54 9 Q72 0 78 17 Q96 26 84 46 L75 61 L25 61Z" fill={a.hairColor}/>;
      case "wolf": return <path d="M15 47 Q8 12 32 8 Q57 -2 79 14 Q96 29 84 58 L92 88 L78 79 L70 48 L30 48 L21 83 L9 90 L16 58Z" fill={a.hairColor}/>;
      default: return <path d="M15 47 Q10 10 50 6 Q89 9 85 47 L75 60 L25 60Z" fill={a.hairColor}/>;
    }
  })();
  const fringe = (() => {
    switch (a.hair) {
      case "crew": return <path d="M18 35 Q27 12 50 12 Q74 12 82 35 L70 31 L60 35 L50 29 L39 35 L28 31Z" fill={a.hairColor}/>;
      case "american-spike": return <path d="M17 38 L25 18 L33 28 L43 7 L49 27 L62 9 L65 29 L80 18 L84 42 Q70 32 60 38 Q49 29 39 39 Q27 32 17 43Z" fill={a.hairColor}/>;
      case "comma": return <path d="M17 39 Q20 9 50 9 Q82 10 84 40 Q75 29 64 34 Q62 47 49 46 Q59 33 50 28 Q34 23 17 43Z" fill={a.hairColor}/>;
      case "side-part": return <path d="M16 39 Q18 8 50 9 Q81 9 84 40 Q66 34 58 19 Q48 35 16 43Z" fill={a.hairColor}/>;
      case "curtain": return <path d="M16 39 Q20 9 50 9 Q81 9 84 40 Q70 31 58 34 Q54 48 50 50 Q47 36 42 34 Q28 31 16 43Z" fill={a.hairColor}/>;
      case "hime": return <path d="M16 39 Q20 9 50 9 Q81 9 84 40 Q72 34 64 36 Q50 30 36 36 Q25 33 16 43Z" fill={a.hairColor}/>;
      case "bob": case "short-bob": return <path d="M17 38 Q25 8 50 10 Q78 8 84 39 Q72 29 64 34 Q51 24 40 35 Q28 29 17 43Z" fill={a.hairColor}/>;
      case "curly": case "wavy-long": return <path d="M17 38 Q19 19 30 24 Q35 9 47 22 Q58 7 66 24 Q79 17 84 40 Q70 34 62 38 Q50 28 39 39 Q27 32 17 43Z" fill={a.hairColor}/>;
      case "micro-fringe": case "textured-crop": return <path d="M16 39 Q20 9 50 9 Q81 9 84 40 Q73 30 65 36 Q53 26 42 37 Q29 31 16 43Z" fill={a.hairColor}/>;
      case "wolf": return <path d="M16 39 Q20 9 50 9 Q81 9 84 40 L76 49 L68 36 L58 43 L50 32 L40 43 L30 35 L21 49Z" fill={a.hairColor}/>;
      default: return <path d="M16 39 Q20 9 50 9 Q81 9 84 40 Q73 30 65 36 Q53 26 42 37 Q29 31 16 43Z" fill={a.hairColor}/>;
    }
  })();
  const headTilt = phase === "apology" ? 9 : phase === "interaction" && action === "kiss" ? -7 : 0;
  const eyeRx = a.eye === "sleepy" ? 6 : a.eye === "phoenix" ? 7 : a.eye === "cat" ? 6.8 : 6.2;
  const eyeRy = a.eye === "sleepy" ? 4 : a.eye === "droopy" ? 8 : a.eye === "phoenix" ? 4.7 : 7.2;
  return <svg className={className} viewBox="0 0 100 100" role="img" aria-label="桌宠形象" xmlns="http://www.w3.org/2000/svg">
    <defs><linearGradient id="pet-cheek-light" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#fff" stopOpacity=".35"/><stop offset="1" stopColor="#fff" stopOpacity="0"/></linearGradient><filter id="pet-soft-shadow" x="-30%" y="-30%" width="160%" height="170%"><feGaussianBlur stdDeviation="2.2"/></filter></defs>
    <ellipse cx="50" cy="94" rx="17" ry="3" fill="#382b36" opacity=".12" filter="url(#pet-soft-shadow)"/>
    <g className={`pet-avatar-body ${phase} ${action}`}>
      <g className="pet-avatar-body-small">
        <path d="M39 72 Q50 67 61 72 L65 88 Q50 92 35 88Z" fill={a.topColor} stroke="#493b38" strokeOpacity=".13" strokeWidth="1"/>
        {["hoodie","jacket","sports"].includes(a.top) && <path d="M41 72 Q50 66 59 72 L56 78 Q50 75 44 78Z" fill="none" stroke="#fff" strokeOpacity=".6" strokeWidth="1.5"/>}
        {["shirt","suit","uniform","vest"].includes(a.top) && <path d="M46 71 L50 77 L54 71 M50 77 L50 88" fill="none" stroke="#fff" strokeOpacity=".8" strokeWidth="1.3"/>}
        {a.top === "dress" && <path d="M37 81 Q50 86 63 81 L68 91 L32 91Z" fill={a.topColor}/>}
        {a.top === "suit" && <path d="M42 72 L50 80 L58 72 L54 89 L46 89Z" fill="#f5eee5"/>}
        {a.top === "cardigan" && <path d="M40 72 L45 72 L45 89 M60 72 L55 72 L55 89" fill="none" stroke="#fff" strokeOpacity=".7" strokeWidth="2"/>}
        <path d="M39 87 L47 87 L46 94 L39 94Z M53 87 L61 87 L61 94 L54 94Z" fill={a.bottomColor}/>
        <path d="M38 94 Q43 91 48 94 M52 94 Q58 91 63 94" fill="none" stroke={a.shoeColor} strokeWidth="3.5" strokeLinecap="round"/>
        <path d="M39 75 Q32 78 35 85 M61 75 Q68 78 65 85" fill="none" stroke={a.skinColor} strokeWidth="4" strokeLinecap="round"/>
      </g>
      <g className="pet-avatar-head" style={{transformOrigin:"50px 43px",transform:`rotate(${headTilt}deg)`}}>
        {hairBack}
        <path d="M17 39 Q17 15 50 13 Q83 15 83 39 Q83 72 50 76 Q17 72 17 39Z" fill={a.skinColor}/>
        <path d="M20 30 Q31 12 50 14 Q70 12 80 31" fill="none" stroke="url(#pet-cheek-light)" strokeWidth="5" strokeLinecap="round"/>
        {fringe}
        {longHair && <><path d="M18 39 Q13 62 22 83 L29 84 L28 48Z M82 39 Q87 62 78 83 L71 84 L72 48Z" fill={a.hairColor}/></>}
        {twinHair && <><circle cx="13" cy="34" r="7" fill={a.hairColor}/><circle cx="87" cy="34" r="7" fill={a.hairColor}/></>}
        {ponyHair && <path d="M76 29 Q92 36 88 61" fill="none" stroke={a.hairColor} strokeWidth="8" strokeLinecap="round"/>}
        {a.hair === "hime" && <><path d="M18 40 L18 64 L27 64 L27 42 M82 40 L82 64 L73 64 L73 42" fill={a.hairColor}/></>}
        <g className="pet-avatar-brows" fill="none" stroke={a.hairColor} strokeWidth="2.3" strokeLinecap="round">
          {angry || a.brow === "sharp" ? <><path d="M31 34 L43 38"/><path d="M57 38 L69 34"/></> : a.brow === "straight" ? <><path d="M31 34 L43 34"/><path d="M57 34 L69 34"/></> : a.brow === "drooped" || sad ? <><path d="M31 36 L42 33"/><path d="M58 33 L69 36"/></> : a.brow === "arched" ? <><path d="M31 36 Q37 27 43 34"/><path d="M57 34 Q63 27 69 36"/></> : <><path d="M32 34 Q37 31 43 34"/><path d="M57 34 Q63 31 68 34"/></>}
        </g>
        <g className="pet-avatar-eyes">
          {closed ? <g fill="none" stroke={a.eyeColor} strokeWidth="2.5" strokeLinecap="round"><path d={a.eye === "smile" ? "M30 44 Q37 37 44 44 M56 44 Q63 37 70 44" : `M31 ${eyeY} Q37 48 44 ${eyeY} M56 ${eyeY} Q63 48 69 ${eyeY}`}/></g>
          : <g>{[35,65].map(x=><g key={x}>
            <ellipse cx={x} cy={eyeY} rx={eyeRx} ry={eyeRy} fill="#fff" transform={a.eye === "phoenix" ? `rotate(${x===35?-12:12} ${x} ${eyeY})` : undefined}/>
            <ellipse cx={x} cy={eyeY+1} rx={a.eye==="cat"?3.2:3.7} ry={a.eye==="sleepy"?3.4:5.2} fill={a.eyeColor}/>
            <ellipse cx={x} cy={eyeY+1} rx="1.7" ry="3.5" fill="#211d25"/>
            <circle cx={x-1.2} cy={eyeY-1.8} r="1.7" fill="#fff"/>
            {a.eye==="sparkle" && <path d={`M${x+2} ${eyeY-5} l1.2 2.3 2.3 1.2 -2.3 1.2 -1.2 2.3 -1.2 -2.3 -2.3 -1.2 2.3 -1.2Z`} fill="#fff"/>}
          </g>)}</g>}
        </g>
        {sad && <path d="M72 48 Q77 55 73 60 Q68 56 72 48Z" fill="#8dc8ec"/>}
        <g className="pet-avatar-cheeks" fill="#ef929c" opacity={mood==="shy"||happy||sad?".72":".42"}><ellipse cx="27" cy="54" rx="6.5" ry="3.2"/><ellipse cx="73" cy="54" rx="6.5" ry="3.2"/></g>
        <g className="pet-avatar-mouth" fill="none" stroke="#a85e67" strokeWidth="2" strokeLinecap="round">{angry?<path d="M44 63 L56 61"/>:sad?<path d="M44 64 Q50 57 56 64"/>:happy?<path d="M43 59 Q50 69 57 59"/>:<path d="M46 61 Q50 65 54 61"/>}</g>
        {a.accessory==="glasses" && <g fill="none" stroke="#49352f" strokeWidth="1.8"><circle cx="35" cy="43" r="9"/><circle cx="65" cy="43" r="9"/><path d="M44 43 H56"/></g>}
        {a.accessory==="hairpin" && <path d="M68 23 l9 4" stroke="#f4c86a" strokeWidth="3.2" strokeLinecap="round"/>}
        {a.accessory==="cap" && <><path d="M17 27 Q50 -1 83 27 L86 31 L14 31Z" fill={a.topColor}/><path d="M48 7 L52 7" stroke="#fff" strokeOpacity=".5" strokeWidth="2"/></>}
        {a.accessory==="headphones" && <><path d="M17 42 Q17 7 50 7 Q83 7 83 42" fill="none" stroke="#6c6687" strokeWidth="5"/><rect x="12" y="38" width="9" height="17" rx="4" fill="#9c91bb"/><rect x="79" y="38" width="9" height="17" rx="4" fill="#9c91bb"/></>}
        {a.accessory==="earrings" && <><circle cx="15" cy="57" r="2.5" fill="#f4c86a"/><circle cx="85" cy="57" r="2.5" fill="#f4c86a"/></>}
        {a.accessory==="ribbon" && <><path d="M71 20 Q58 10 61 24 Q66 29 71 23 Q76 29 82 24 Q85 10 71 20Z" fill="#e7a7b7"/></>}
      </g>
      {phase==="interaction"&&action==="kiss"&&<text x="80" y="17" fontSize="15" fill="#ed7d9a">♥</text>}
      {phase==="apology"&&<text x="82" y="18" fontSize="12" fill="#8d83b8">✦</text>}
    </g>
  </svg>;
}
