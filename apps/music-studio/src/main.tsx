import React from "react";
import { createRoot } from "react-dom/client";
import { musicStudioHost } from "./host";

function App() {
  return (
    <main style={{
      minHeight: "100dvh",
      padding: "24px 18px calc(24px + env(safe-area-inset-bottom))",
      boxSizing: "border-box",
      color: "#f7f3ff",
      background: "radial-gradient(circle at 80% 0%, #393052 0, #171522 48%, #111018 100%)",
      fontFamily: "system-ui, sans-serif",
    }}>
      <header>
        <div style={{ opacity: 0.65, fontSize: 12, letterSpacing: 3 }}>FLOAT MUSIC STUDIO</div>
        <h1 style={{ fontSize: 30, margin: "12px 0 8px" }}>音乐工作室</h1>
        <p style={{ opacity: 0.7, marginTop: 0 }}>独立创作 · 多轨编曲 · 角色共创</p>
      </header>
      <section style={{
        marginTop: 28, padding: 18, borderRadius: 20,
        background: "rgba(255,255,255,.07)", border: "1px solid rgba(255,255,255,.1)",
      }}>
        <strong>{musicStudioHost.mode === "phone" ? "已连接 Float Phone" : "独立运行模式"}</strong>
        <p style={{ opacity: 0.7, lineHeight: 1.6 }}>
          独立应用骨架已启动。下一步将把现有演奏、编曲、歌词、角色创作和演唱工作区迁入这里。
        </p>
      </section>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode><App /></React.StrictMode>,
);
