// src/App.jsx
import React, { useEffect, useMemo, useState } from "react";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  PieChart,
  Pie,
  Cell,
  CartesianGrid,
} from "recharts";

/* ---------- helpers ---------- */
const pad = (n) => String(n).padStart(2, "0");
const fmt = (s) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  return `${pad(h)}:${pad(m)}:${pad(sec)}`;
};

// LOCAL date keys (fixes week bar vs. timezone)
const dateKeyLocal = (d) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayKey = () => dateKeyLocal(new Date());
const yesterdayKey = () => {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return dateKeyLocal(d);
};

// download JSON helper (export)
function download(filename, dataObj) {
  const blob = new Blob([JSON.stringify(dataObj, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/* ---------- storage keys ---------- */
const LS_GOALS = "pc_goals_v1";
const LS_SESSIONS = "pc_sessions_v1";
const LS_STATS = "pc_stats_v1";

/* focused seconds for a saved session */
const sessionFocusSeconds = (s) =>
  Math.max(
    0,
    Math.floor((s.endMs - s.startMs) / 1000) - Math.floor((s.breakMs || 0) / 1000)
  );

/* ---------- app ---------- */
export default function App() {
  // goals: {id, title, color, dailySeconds, group?, completedAt?}
  const [goals, setGoals] = useState(() => {
    try {
      const g = JSON.parse(localStorage.getItem(LS_GOALS) || "[]");
      return Array.isArray(g) ? g : [];
    } catch {
      return [];
    }
  });

  // finished sessions: {id, goalId|null, startMs, endMs, breakMs, breakCount, dateKey}
  // Normalize any existing records to LOCAL day keys based on startMs.
  const [sessions, setSessions] = useState(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(LS_SESSIONS) || "[]");
      return raw.map((s) => ({
        ...s,
        breakCount: typeof s.breakCount === "number" ? s.breakCount : (s.breakMs ? 1 : 0),
        dateKey: dateKeyLocal(new Date(s.startMs)),
      }));
    } catch {
      return [];
    }
  });

  // streak & coins
  const [stats, setStats] = useState(() => {
    try {
      return JSON.parse(
        localStorage.getItem(LS_STATS) ||
          `{"streak":0,"lastActiveDate":null,"coins":0,"installedOn":"${new Date().toISOString()}"}`
      );
    } catch {
      return { streak: 0, lastActiveDate: null, coins: 0, installedOn: new Date().toISOString() };
    }
  });

  useEffect(() => localStorage.setItem(LS_GOALS, JSON.stringify(goals)), [goals]);
  useEffect(() => localStorage.setItem(LS_SESSIONS, JSON.stringify(sessions)), [sessions]);
  useEffect(() => localStorage.setItem(LS_STATS, JSON.stringify(stats)), [stats]);

  // ---- Export / Import / Reset ----
  const exportAll = () => {
    download(
      `zentrack-backup-${new Date().toISOString().slice(0, 10)}.json`,
      { goals, sessions, stats }
    );
  };

  const importAll = async (file) => {
    if (!file) return;
    const text = await file.text();
    try {
      const data = JSON.parse(text);
      if (Array.isArray(data.goals)) setGoals(data.goals);
      if (Array.isArray(data.sessions)) {
        setSessions(
          data.sessions.map((s) => ({
            ...s,
            dateKey: s.startMs ? dateKeyLocal(new Date(s.startMs)) : todayKey(),
            breakCount: typeof s.breakCount === "number" ? s.breakCount : (s.breakMs ? 1 : 0),
          }))
        );
      }
      if (data.stats && typeof data.stats === "object") setStats(data.stats);
      alert("Import complete ✅");
    } catch {
      alert("Invalid backup file ❌");
    }
  };

  const resetAll = () => {
    if (!confirm("Delete all goals, sessions, and stats? This cannot be undone.")) return;
    setGoals([]);
    setSessions([]);
    setStats({ streak: 0, lastActiveDate: null, coins: 0, installedOn: new Date().toISOString() });
    alert("All data cleared.");
  };

  // active session while running:
  // {id, goalId|null, startMs, breakMs(ms), breakStartMs|null, breakCount, dateKey}
  const [session, setSession] = useState(null);

  // tick every second when running
  const [, force] = useState(0);
  useEffect(() => {
    if (!session) return;
    const id = setInterval(() => force((x) => x + 1), 1000);
    return () => clearInterval(id);
  }, [session]);

  const nowMs = Date.now();
  const elapsed = useMemo(() => {
    if (!session) return 0;
    const base = Math.floor((nowMs - session.startMs) / 1000);
    const breakElapsed = session.breakStartMs
      ? Math.floor((nowMs - session.breakStartMs) / 1000)
      : 0;
    return base - Math.floor(((session.breakMs || 0) + breakElapsed) / 1000);
  }, [session, nowMs]);

  // focus seconds per goal for today (includes live session)
  const focusByGoalToday = useMemo(() => {
    const k = todayKey();
    const map = new Map();
    sessions
      .filter((s) => s.dateKey === k && s.endMs)
      .forEach((s) => {
        const dur = sessionFocusSeconds(s);
        map.set(s.goalId, (map.get(s.goalId) || 0) + dur);
      });
    if (session && session.dateKey === k && session.goalId != null) {
      map.set(session.goalId, (map.get(session.goalId) || 0) + elapsed);
    }
    return map;
  }, [sessions, session, elapsed]);

  const totalGoalSecondsToday = goals
    .filter((g) => !g.completedAt)
    .reduce((sum, g) => sum + (g.dailySeconds || 0), 0);
  const totalFocusToday = [...focusByGoalToday.values()].reduce((a, b) => a + b, 0);
  const achievement = totalGoalSecondsToday
    ? Math.min(100, Math.round((100 * totalFocusToday) / totalGoalSecondsToday))
    : 0;

  /* ---------- weekly chart data (Mon–Sun of current week) ---------- */
  const weekDays = (() => {
    const d = new Date();
    const day = d.getDay(); // 0=Sun..6=Sat
    const monday = new Date(d);
    monday.setDate(d.getDate() - ((day + 6) % 7)); // back to Monday
    return Array.from({ length: 7 }, (_, i) => {
      const x = new Date(monday);
      x.setDate(monday.getDate() + i);
      return x;
    });
  })();

  const totalByDay = useMemo(() => {
    const map = new Map(); // yyyy-mm-dd -> seconds
    sessions.forEach((s) => {
      if (!s.endMs) return;
      const k = s.dateKey; // already LOCAL (normalized above)
      map.set(k, (map.get(k) || 0) + sessionFocusSeconds(s));
    });
    if (session) {
      const k = todayKey();
      map.set(k, (map.get(k) || 0) + elapsed);
    }
    return map;
  }, [sessions, session, elapsed]);

  const weekData = weekDays.map((d) => {
    const k = dateKeyLocal(d);
    return {
      k,
      label: d.toLocaleDateString(undefined, { weekday: "short" }),
      sec: totalByDay.get(k) || 0,
    };
  });
  const weekTotal = weekData.reduce((a, b) => a + b.sec, 0);
  const maxDay = Math.max(1, ...weekData.map((d) => d.sec));

  /* ---------- Analytics data ---------- */
  // Last 14 days (including today) — daily focused seconds
  const last14Days = (() => {
    const arr = [];
    const today = new Date();
    for (let i = 13; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      arr.push(d);
    }
    return arr;
  })();

  const dailyTrendData = last14Days.map((d) => {
    const k = dateKeyLocal(d);
    const sec = totalByDay.get(k) || 0;
    return {
      day: d.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
      minutes: Math.round(sec / 60),
    };
  });

  // Goal distribution for the current week (Mon–Sun)
  const weekKeys = new Set(weekDays.map((d) => dateKeyLocal(d)));
  const focusByGoalThisWeek = new Map();

  sessions.forEach((s) => {
    if (!s.endMs) return;
    if (!weekKeys.has(s.dateKey)) return;
    const sec = sessionFocusSeconds(s);
    focusByGoalThisWeek.set(s.goalId, (focusByGoalThisWeek.get(s.goalId) || 0) + sec);
  });
  if (session && weekKeys.has(session.dateKey) && session.goalId != null) {
    focusByGoalThisWeek.set(
      session.goalId,
      (focusByGoalThisWeek.get(session.goalId) || 0) + elapsed
    );
  }

  const goalDistributionData = [...focusByGoalThisWeek.entries()]
    .map(([goalId, sec]) => {
      const g = goals.find((x) => x.id === goalId);
      return {
        name: g?.title || "Quick",
        value: Math.max(0, Math.round(sec / 60)), // minutes
        color: g?.color || "#a78bfa",
      };
    })
    .filter((d) => d.value > 0);

  /* ---------- actions ---------- */
  const startSession = (goalId = null) => {
    if (session) return; // prevent overlap
    const s = {
      id: crypto.randomUUID(),
      goalId,
      startMs: Date.now(),
      breakMs: 0,
      breakStartMs: null,
      breakCount: 0,
      dateKey: todayKey(), // LOCAL day key
    };
    setSession(s);
  };

  const toggleBreak = () => {
    if (!session) return;
    setSession((s) => {
      if (!s.breakStartMs) {
        // start break
        return { ...s, breakStartMs: Date.now(), breakCount: (s.breakCount || 0) + 1 };
      }
      // end break
      const add = Date.now() - s.breakStartMs;
      return { ...s, breakMs: (s.breakMs || 0) + add, breakStartMs: null };
    });
  };

  // records, coins, streak
  const stopSession = () => {
    if (!session) return;
    setSession((s) => {
      if (!s) return s;
      const endMs = Date.now();
      const finalBreak = s.breakStartMs ? endMs - s.breakStartMs : 0;
      const record = {
        id: s.id,
        goalId: s.goalId,
        startMs: s.startMs,
        endMs,
        breakMs: (s.breakMs || 0) + finalBreak,
        breakCount: s.breakCount || 0,
        dateKey: s.dateKey,
      };
      setSessions((prev) => [record, ...prev]);

      // coins: 1 per 10 minutes focused
      const durSec = sessionFocusSeconds(record);
      const earned = Math.floor(durSec / 600); // 600s = 10 min
      if (earned > 0) setStats((st) => ({ ...st, coins: st.coins + earned }));

      // streak: mark active day and increment if yesterday was last active
      if (durSec > 0) {
        setStats((st) => {
          const today = todayKey();
          if (st.lastActiveDate === today) return st;
          if (st.lastActiveDate === yesterdayKey()) {
            return { ...st, lastActiveDate: today, streak: (st.streak || 0) + 1 };
          }
          return { ...st, lastActiveDate: today, streak: 1 };
        });
      }

      return null;
    });
  };

  const [showAdd, setShowAdd] = useState(false);
  const [showBreaks, setShowBreaks] = useState(false);
  const [showMyGoals, setShowMyGoals] = useState(false);
  const activeGoals = goals.filter((g) => !g.completedAt);
  const completedGoals = goals.filter((g) => !!g.completedAt);

  return (
    <div className="min-h-screen bg-gradient-to-b from-purple-100 to-white text-gray-800">
      {/* header */}
      <header className="px-5 py-4 flex items-center justify-between">
        <h1 className="text-2xl font-semibold">FLIP · Focus</h1>
        <div className="flex items-center gap-3">
          <div className="hidden md:block text-sm opacity-70">{new Date().toDateString()}</div>

          {/* Export */}
          <button
            onClick={exportAll}
            className="px-3 py-1.5 text-sm rounded-lg bg-white border hover:bg-gray-50"
            title="Download backup"
          >
            Export
          </button>

          {/* Import */}
          <label
            className="px-3 py-1.5 text-sm rounded-lg bg-white border hover:bg-gray-50 cursor-pointer"
            title="Restore from backup"
          >
            Import
            <input
              type="file"
              accept="application/json"
              className="hidden"
              onChange={(e) => importAll(e.target.files?.[0])}
            />
          </label>

          {/* Reset */}
          <button
            onClick={resetAll}
            className="px-3 py-1.5 text-sm rounded-lg bg-red-50 text-red-700 border border-red-200 hover:bg-red-100"
            title="Clear all data"
          >
            Reset
          </button>
        </div>
      </header>

      {/* big timer */}
      <section className="px-5">
        <div className="rounded-2xl bg-purple-500 text-white p-6 shadow-md">
          <div className="text-center text-5xl font-mono tracking-widest select-none">
            {fmt(elapsed)}
          </div>
          <div className="mt-4 flex items-center justify-center gap-3">
            {!session && (
              <>
                <button
                  onClick={() => startSession(null)}
                  className="px-4 py-2 rounded-xl bg-green-600 hover:bg-green-700 text-white font-medium shadow"
                >
                  Quick Start
                </button>
                {activeGoals.length > 0 && (
                  <select
                    defaultValue=""
                    onChange={(e) => startSession(e.target.value)}
                    className="px-3 py-2 rounded-xl text-purple-700 font-medium shadow bg-white"
                  >
                    <option value="" disabled>
                      Start for a goal…
                    </option>
                    {activeGoals.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.title}
                      </option>
                    ))}
                  </select>
                )}
              </>
            )}
            {session && (
              <>
                <button
                  onClick={toggleBreak}
                  className={`px-4 py-2 rounded-xl font-medium shadow ${
                    session.breakStartMs
                      ? "bg-yellow-200 text-yellow-900"
                      : "bg-white text-purple-700"
                  }`}
                >
                  {session.breakStartMs ? "End Break" : "Start Break"}
                </button>
                {/* OPEN the break sheet */}
                <button
                  onClick={() => setShowBreaks(true)}
                  className="px-4 py-2 rounded-xl bg-white text-purple-700 font-medium shadow"
                >
                  Take a break ▾
                </button>
                <button
                  onClick={stopSession}
                  className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-medium"
                >
                  Finish
                </button>
              </>
            )}
          </div>
          {session?.goalId && (
            <div className="mt-3 text-center text-sm opacity-80">
              Tracking for: {activeGoals.find((g) => g.id === session.goalId)?.title || "Quick"}
              {session?.breakCount ? ` · Breaks: ${session.breakCount}` : ""}
            </div>
          )}
        </div>
      </section>

      {/* achievement */}
      <section className="px-5 mt-5">
        <div className="rounded-2xl bg-white p-4 shadow-sm flex items-center justify-between">
          <div>
            <div className="text-xs uppercase tracking-wide text-gray-500">Achievement</div>
            <div className="text-2xl font-semibold">{achievement}%</div>
          </div>
          <div className="w-48 h-3 bg-gray-200 rounded-full overflow-hidden">
            <div className="h-full bg-purple-500" style={{ width: `${achievement}%` }} />
          </div>
        </div>
      </section>

      {/* streak + coins */}
      <section className="px-5 mt-4">
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-2xl bg-white p-4 shadow-sm">
            <div className="text-xs uppercase tracking-wide text-gray-500 flex items-center gap-1">
              Streak <span className="text-orange-500">🔥</span>
            </div>
            <div className="text-2xl font-semibold">{stats.streak} days</div>
          </div>
          <div className="rounded-2xl bg-white p-4 shadow-sm">
            <div className="text-xs uppercase tracking-wide text-gray-500 flex items-center gap-1">
              Coins <span className="text-amber-600">🪙</span>
            </div>
            <div className="text-2xl font-semibold">{stats.coins}</div>
          </div>
        </div>
      </section>

      {/* week chart (fixed-height columns so % heights work) */}
      <section className="px-5 mt-5">
        <div className="rounded-2xl bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <div className="text-lg font-semibold">This Week</div>
            <div className="text-sm text-gray-500">Total: {fmt(weekTotal)}</div>
          </div>

          <div className="grid grid-cols-7 gap-4">
            {weekData.map((d) => {
              const pct = (d.sec / maxDay) * 100 || 0;
              const label =
                d.sec >= 3600
                  ? `${Math.floor(d.sec / 3600)}h${String(
                      Math.floor((d.sec % 3600) / 60)
                    ).padStart(2, "0")}`
                  : `${Math.floor(d.sec / 60)}m`;
              return (
                <div key={d.k} className="flex flex-col items-center">
                  {/* numeric label above bar */}
                  <div className="text-[11px] text-gray-600 h-4 leading-4 mb-1">
                    {d.sec ? label : ""}
                  </div>

                  {/* bar container with explicit height */}
                  <div className="relative h-32 w-8 bg-purple-100 rounded-md overflow-hidden">
                    <div
                      className="absolute bottom-0 left-0 w-full bg-purple-500 rounded-md transition-all duration-300"
                      style={{ height: `${Math.max(4, pct)}%` }}
                      title={fmt(d.sec)}
                    />
                  </div>

                  {/* day label */}
                  <div className="text-[10px] text-gray-500 leading-tight mt-1 text-center">
                    {d.label}
                    <div className="text-[9px]">{fmt(d.sec)}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Analytics */}
      <section className="px-5 mt-6">
        <div className="grid gap-5 md:grid-cols-2">
          {/* Daily Trend (last 14 days) */}
          <div className="rounded-2xl bg-white p-4 shadow-sm">
            <div className="text-lg font-semibold mb-3">Daily Trend (Last 14 days)</div>
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={dailyTrendData} margin={{ top: 5, right: 10, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="day" tick={{ fontSize: 11 }} interval={1} />
                  <YAxis
                    tick={{ fontSize: 11 }}
                    width={40}
                    label={{ value: "min", angle: -90, position: "insideLeft", offset: 10 }}
                  />
                  <Tooltip formatter={(v) => [`${v} min`, "Focus"]} />
                  <Line
                    type="monotone"
                    dataKey="minutes"
                    stroke="#7c3aed"
                    strokeWidth={2}
                    dot={{ r: 2 }}
                    activeDot={{ r: 4 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Goal Distribution (this week) */}
          <div className="rounded-2xl bg-white p-4 shadow-sm">
            <div className="text-lg font-semibold mb-3">Goal Distribution (This Week)</div>
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Tooltip formatter={(v, n) => [`${v} min`, n]} />
                  <Pie
                    dataKey="value"
                    data={
                      goalDistributionData.length
                        ? goalDistributionData
                        : [{ name: "No data", value: 1, color: "#e5e7eb" }]
                    }
                    innerRadius={50}
                    outerRadius={80}
                    paddingAngle={2}
                  >
                    {(goalDistributionData.length
                      ? goalDistributionData
                      : [{ color: "#e5e7eb" }]).map((entry, idx) => (
                      <Cell key={idx} fill={entry.color} />
                    ))}
                  </Pie>
                </PieChart>
              </ResponsiveContainer>
              <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
                {goalDistributionData.map((d, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <span className="w-3 h-3 rounded-sm" style={{ backgroundColor: d.color }} />
                    <span className="truncate">{d.name}</span>
                    <span className="ml-auto tabular-nums">{d.value}m</span>
                  </div>
                ))}
                {!goalDistributionData.length && (
                  <div className="text-gray-500 text-sm">No focused time logged this week.</div>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* goals */}
      <section className="px-5 mt-6">
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-lg font-semibold">Today's Goal List</h2>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowMyGoals(true)}
              className="px-3 py-2 rounded-xl bg-white border text-sm"
              title="Manage all goals"
            >
              My Goals
            </button>
            <button
              onClick={() => setShowAdd(true)}
              className="px-3 py-2 rounded-xl bg-purple-600 text-white text-sm shadow"
            >
              + Add Goal
            </button>
          </div>
        </div>

        {activeGoals.length === 0 && (
          <div className="text-sm text-gray-500">No goals yet. Add one!</div>
        )}

        <div className="grid gap-3">
          {activeGoals.map((g) => {
            const done = focusByGoalToday.get(g.id) || 0;
            const pct = g.dailySeconds
              ? Math.min(100, Math.round((100 * done) / g.dailySeconds))
              : 0;
            return (
              <div key={g.id} className="rounded-2xl bg-white p-4 shadow-sm">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <span
                      className="w-4 h-4 rounded-full"
                      style={{ backgroundColor: g.color || "#94a3b8" }}
                    />
                    <div>
                      <div className="font-medium">{g.title}</div>
                      <div className="text-xs text-gray-500">
                        {fmt(done)} / {fmt(g.dailySeconds)}
                      </div>
                    </div>
                  </div>
                  <div className="text-sm font-semibold">{pct}%</div>
                </div>
                <div className="mt-2 w-full h-2 bg-gray-200 rounded-full overflow-hidden">
                  <div className="h-full bg-purple-500" style={{ width: `${pct}%` }} />
                </div>
                <div className="mt-3 flex gap-2">
                  <button
                    onClick={() => startSession(g.id)}
                    disabled={!!session}
                    className="px-3 py-1.5 rounded-lg text-sm bg-purple-50 text-purple-700 disabled:opacity-50"
                  >
                    Start
                  </button>
                  <button
                    onClick={() =>
                      setShowMyGoals(true)
                    }
                    className="px-3 py-1.5 rounded-lg text-sm bg-white border"
                  >
                    Edit…
                  </button>
                  <button
                    onClick={() =>
                      setGoals((prev) =>
                        prev.map((x) => (x.id === g.id ? { ...x, completedAt: new Date().toISOString() } : x))
                      )
                    }
                    className="px-3 py-1.5 rounded-lg text-sm bg-emerald-50 text-emerald-700"
                  >
                    Complete
                  </button>
                  <button
                    onClick={() => setGoals((prev) => prev.filter((x) => x.id !== g.id))}
                    className="px-3 py-1.5 rounded-lg text-sm bg-red-50 text-red-700"
                  >
                    Delete
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* today's sessions */}
      <section className="px-5 mt-6 pb-24">
        <h2 className="text-lg font-semibold mb-2">Today's Sessions</h2>
        {sessions.filter((s) => s.dateKey === todayKey()).length === 0 && (
          <div className="text-sm text-gray-500">No sessions yet.</div>
        )}
        <div className="grid gap-2">
          {sessions
            .filter((s) => s.dateKey === todayKey())
            .map((s) => {
              const dur = sessionFocusSeconds(s);
              const goalTitle = activeGoals.find((g) => g.id === s.goalId)?.title
                || goals.find((g) => g.id === s.goalId)?.title
                || "Quick";
              return (
                <div
                  key={s.id}
                  className="rounded-xl bg-white p-3 shadow-sm text-sm flex items-center justify-between"
                >
                  <div>
                    <div className="font-medium">{goalTitle}</div>
                    <div className="text-gray-500">
                      Focus {fmt(dur)} · Break {fmt(Math.floor((s.breakMs || 0) / 1000))} ·
                      {" "}#Breaks {s.breakCount ?? 0}
                    </div>
                  </div>
                  <div className="text-gray-500">
                    {new Date(s.startMs).toLocaleTimeString()} –{" "}
                    {new Date(s.endMs).toLocaleTimeString()}
                  </div>
                </div>
              );
            })}
        </div>
      </section>

      {showAdd && (
        <AddGoalSheet
          onClose={() => setShowAdd(false)}
          onAdd={(g) => setGoals((p) => [g, ...p])}
        />
      )}

      {showBreaks && session && <BreakSheet onClose={() => setShowBreaks(false)} />}

      {showMyGoals && (
        <MyGoalsSheet
          goals={goals}
          sessions={sessions}
          onClose={() => setShowMyGoals(false)}
          onEdit={(updated) =>
            setGoals((prev) => prev.map((g) => (g.id === updated.id ? updated : g)))
          }
          onDelete={(id) => setGoals((prev) => prev.filter((g) => g.id !== id))}
          onComplete={(id) =>
            setGoals((prev) =>
              prev.map((g) => (g.id === id ? { ...g, completedAt: new Date().toISOString() } : g))
            )
          }
          onResetToActive={(id) =>
            setGoals((prev) => prev.map((g) => (g.id === id ? { ...g, completedAt: null } : g)))
          }
        />
      )}
    </div>
  );
}

/* ---------- Add Goal Sheet (hours + minutes) ---------- */
function AddGoalSheet({ onClose, onAdd }) {
  const [title, setTitle] = useState("");
  const [hours, setHours] = useState(1);
  const [minutes, setMinutes] = useState(0);
  const [color, setColor] = useState("#a78bfa");
  const [group, setGroup] = useState("");

  const submit = () => {
    if (!title.trim()) return;
    const totalSeconds = Math.max(
      0,
      Math.floor(Number(hours) * 3600 + Number(minutes) * 60)
    );
    onAdd({
      id: crypto.randomUUID(),
      title: title.trim(),
      color,
      dailySeconds: totalSeconds,
      group: group.trim() || undefined,
      completedAt: null,
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-end sm:items-center sm:justify-center z-50">
      <div className="w-full sm:w-[32rem] bg-white rounded-t-2xl sm:rounded-2xl p-5">
        <div className="text-lg font-semibold mb-3">Set New Goal</div>

        <label className="block text-sm mb-1">Title</label>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="w-full border rounded-xl px-3 py-2 mb-3"
          placeholder="e.g., DSA"
        />

        <label className="block text-sm mb-1">Group (optional)</label>
        <input
          value={group}
          onChange={(e) => setGroup(e.target.value)}
          className="w-full border rounded-xl px-3 py-2 mb-3"
          placeholder="e.g., Academics"
        />

        <label className="block text-sm mb-1">Daily Goal Time</label>
        <div className="flex gap-3 mb-3">
          <input
            type="number"
            min={0}
            value={hours}
            onChange={(e) => setHours(e.target.value)}
            className="w-20 border rounded-xl px-3 py-2"
            placeholder="Hours"
          />
          <input
            type="number"
            min={0}
            max={59}
            value={minutes}
            onChange={(e) => setMinutes(e.target.value)}
            className="w-20 border rounded-xl px-3 py-2"
            placeholder="Mins"
          />
        </div>

        <label className="block text-sm mb-1">Color</label>
        <div className="flex gap-2 mb-4">
          {[
            "#fca5a5",
            "#fdba74",
            "#fde047",
            "#86efac",
            "#93c5fd",
            "#a78bfa",
            "#f0abfc",
            "#60a5fa",
            "#fb7185",
          ].map((c) => (
            <button
              key={c}
              onClick={() => setColor(c)}
              className={`w-7 h-7 rounded-full border ${
                color === c ? "ring-2 ring-purple-500" : ""
              }`}
              style={{ backgroundColor: c }}
              title={c}
            />
          ))}
        </div>

        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="px-3 py-2 text-sm rounded-xl bg-gray-100">
            Cancel
          </button>
          <button onClick={submit} className="px-3 py-2 text-sm rounded-xl bg-purple-600 text-white">
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------- My Goals Sheet (manage Active / Completed) ---------- */
function MyGoalsSheet({ goals, sessions, onClose, onEdit, onDelete, onComplete, onResetToActive }) {
  const [tab, setTab] = useState("active"); // 'active' | 'completed'
  const active = goals.filter((g) => !g.completedAt);
  const completed = goals.filter((g) => !!g.completedAt);
  const [editing, setEditing] = useState(null);

  const last7DaysKeys = (() => {
    const keys = new Set();
    const t = new Date();
    for (let i = 0; i < 7; i++) {
      const d = new Date(t);
      d.setDate(t.getDate() - i);
      keys.add(dateKeyLocal(d));
    }
    return keys;
  })();

  const statsByGoal = useMemo(() => {
    const map = new Map(); // goalId -> {lastSec, total7d}
    goals.forEach((g) => map.set(g.id, { lastSec: 0, total7d: 0 }));
    sessions
      .filter((s) => s.goalId && s.endMs)
      .forEach((s) => {
        const sec = sessionFocusSeconds(s);
        const g = map.get(s.goalId) || { lastSec: 0, total7d: 0 };
        // last session seconds
        if (!g._lastTime || s.endMs > g._lastTime) {
          g._lastTime = s.endMs;
          g.lastSec = sec;
        }
        // 7-day total
        if (last7DaysKeys.has(s.dateKey)) g.total7d += sec;
        map.set(s.goalId, g);
      });
    return map;
  }, [goals, sessions]);

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-stretch sm:justify-end">
      <div className="w-full sm:w-[38rem] bg-white h-[92vh] sm:h-full rounded-t-2xl sm:rounded-none sm:rounded-l-2xl p-5 overflow-y-auto">
        <div className="flex items-center justify-between mb-3">
          <div className="text-lg font-semibold">My Goals</div>
          <button onClick={onClose} className="text-sm text-gray-500">Close</button>
        </div>

        <div className="flex gap-2 mb-4">
          <button
            onClick={() => setTab("active")}
            className={`px-3 py-1.5 rounded-xl text-sm ${tab === "active" ? "bg-purple-600 text-white" : "bg-gray-100"}`}
          >
            In Progress ({active.length})
          </button>
          <button
            onClick={() => setTab("completed")}
            className={`px-3 py-1.5 rounded-xl text-sm ${tab === "completed" ? "bg-purple-600 text-white" : "bg-gray-100"}`}
          >
            Completed ({completed.length})
          </button>
        </div>

        {(tab === "active" ? active : completed).map((g) => {
          const st = statsByGoal.get(g.id) || { lastSec: 0, total7d: 0 };
          return (
            <div key={g.id} className="rounded-2xl border p-4 mb-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span className="w-4 h-4 rounded-full" style={{ backgroundColor: g.color || "#94a3b8" }} />
                  <div>
                    <div className="font-medium">{g.title}</div>
                    <div className="text-xs text-gray-500">
                      Daily target {fmt(g.dailySeconds)} · Last {fmt(st.lastSec)} · 7-day {fmt(st.total7d)}
                      {g.group ? ` · ${g.group}` : ""}
                    </div>
                  </div>
                </div>
                <div className="flex gap-2">
                  {tab === "active" ? (
                    <>
                      <button onClick={() => setEditing(g)} className="px-3 py-1.5 rounded-lg text-sm bg-white border">Edit</button>
                      <button onClick={() => onComplete(g.id)} className="px-3 py-1.5 rounded-lg text-sm bg-emerald-50 text-emerald-700">Complete</button>
                      <button onClick={() => onDelete(g.id)} className="px-3 py-1.5 rounded-lg text-sm bg-red-50 text-red-700">Delete</button>
                    </>
                  ) : (
                    <>
                      <button onClick={() => onResetToActive(g.id)} className="px-3 py-1.5 rounded-lg text-sm bg-white border">Reset to active</button>
                      <button onClick={() => onDelete(g.id)} className="px-3 py-1.5 rounded-lg text-sm bg-red-50 text-red-700">Delete</button>
                    </>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {editing && (
          <EditGoalSheet
            goal={editing}
            onClose={() => setEditing(null)}
            onSave={(upd) => { onEdit(upd); setEditing(null); }}
          />
        )}
      </div>
    </div>
  );
}

/* ---------- Edit Goal Sheet ---------- */
function EditGoalSheet({ goal, onClose, onSave }) {
  const [title, setTitle] = useState(goal.title);
  const [hours, setHours] = useState(Math.floor((goal.dailySeconds || 0) / 3600));
  const [minutes, setMinutes] = useState(Math.floor(((goal.dailySeconds || 0) % 3600) / 60));
  const [color, setColor] = useState(goal.color || "#a78bfa");
  const [group, setGroup] = useState(goal.group || "");

  const submit = () => {
    const totalSeconds = Math.max(
      0,
      Math.floor(Number(hours) * 3600 + Number(minutes) * 60)
    );
    onSave({ ...goal, title: title.trim(), color, group: group.trim() || undefined, dailySeconds: totalSeconds });
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-end sm:items-center sm:justify-center z-[60]">
      <div className="w-full sm:w-[32rem] bg-white rounded-t-2xl sm:rounded-2xl p-5">
        <div className="text-lg font-semibold mb-3">Edit Goal</div>

        <label className="block text-sm mb-1">Title</label>
        <input value={title} onChange={(e)=>setTitle(e.target.value)} className="w-full border rounded-xl px-3 py-2 mb-3"/>

        <label className="block text-sm mb-1">Group (optional)</label>
        <input value={group} onChange={(e)=>setGroup(e.target.value)} className="w-full border rounded-xl px-3 py-2 mb-3"/>

        <label className="block text-sm mb-1">Daily Goal Time</label>
        <div className="flex gap-3 mb-3">
          <input type="number" min={0} value={hours} onChange={(e)=>setHours(e.target.value)} className="w-20 border rounded-xl px-3 py-2"/>
          <input type="number" min={0} max={59} value={minutes} onChange={(e)=>setMinutes(e.target.value)} className="w-20 border rounded-xl px-3 py-2"/>
        </div>

        <label className="block text-sm mb-1">Color</label>
        <div className="flex gap-2 mb-4">
          {["#fca5a5","#fdba74","#fde047","#86efac","#93c5fd","#a78bfa","#f0abfc","#60a5fa","#fb7185"].map((c)=>(
            <button key={c} onClick={()=>setColor(c)} className={`w-7 h-7 rounded-full border ${color===c?"ring-2 ring-purple-500":""}`} style={{backgroundColor:c}}/>
          ))}
        </div>

        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="px-3 py-2 text-sm rounded-xl bg-gray-100">Cancel</button>
          <button onClick={submit} className="px-3 py-2 text-sm rounded-xl bg-purple-600 text-white">Save</button>
        </div>
      </div>
    </div>
  );
}

/* ---------- Break Sheet + Mini-apps ---------- */
function BreakSheet({ onClose }) {
  const [mode, setMode] = useState(null); // 'breathe' | 'schulte' | 'bubbles'
  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-end sm:items-center sm:justify-center">
      <div className="w-full sm:w-[32rem] bg-white rounded-t-2xl sm:rounded-2xl p-5">
        <div className="flex items-center justify-between mb-2">
          <div className="text-lg font-semibold">Take a break</div>
          <button onClick={onClose} className="text-sm text-gray-500">Close</button>
        </div>

        {!mode && (
          <div className="grid gap-2">
            <BreakBtn onClick={() => setMode("breathe")} label="Deep Breath" />
            <BreakBtn onClick={() => setMode("schulte")} label="Schulte Table" />
            <BreakBtn onClick={() => setMode("bubbles")} label="Bubbles" />
          </div>
        )}

        {mode === "breathe" && <Breathing />}
        {mode === "schulte" && <Schulte onBack={() => setMode(null)} />}
        {mode === "bubbles" && <Bubbles onBack={() => setMode(null)} />}
      </div>
    </div>
  );
}

function BreakBtn({ label, onClick }) {
  return (
    <button
      onClick={onClick}
      className="w-full text-left px-4 py-3 rounded-xl bg-purple-50 text-purple-800 hover:bg-purple-100"
    >
      {label}
    </button>
  );
}

/* ---------- Improved Deep Breath ---------- */
function Breathing() {
  // patterns: [inhale, hold, exhale] seconds
  const patterns = {
    "Box 4-4-4": [4, 4, 4],
    "4-7-8": [4, 7, 8],
    "5-5-5": [5, 5, 5],
  };

  const [patternName, setPatternName] = useState("Box 4-4-4");
  const [minutes, setMinutes] = useState(2);
  const [running, setRunning] = useState(true);
  const [[phase, left], setPhaseLeft] = useState([
    "Inhale",
    patterns["Box 4-4-4"][0],
  ]);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    const [i] = patterns[patternName];
    setPhaseLeft(["Inhale", i]);
    setElapsed(0);
    setRunning(true);
  }, [patternName]);

  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => {
      setElapsed((t) => t + 1);
      setPhaseLeft(([p, s]) => {
        if (s > 1) return [p, s - 1];
        const [i, h, e] = patterns[patternName];
        if (p === "Inhale") return ["Hold", h || 0];
        if (p === "Hold") return ["Exhale", e];
        return ["Inhale", i];
      });
    }, 1000);
    return () => clearInterval(id);
  }, [running, patternName]);

  const totalSeconds = minutes * 60;
  const finished = elapsed >= totalSeconds;
  const scale = phase === "Inhale" ? 1.15 : phase === "Exhale" ? 0.9 : 1.0;

  return (
    <div className="mt-2 space-y-3">
      <div className="flex items-center justify-between">
        <div className="text-sm text-gray-500">Deep Breath</div>
        <div className="flex items-center gap-2">
          <select
            className="border rounded-lg px-2 py-1 text-sm"
            value={patternName}
            onChange={(e) => setPatternName(e.target.value)}
          >
            {Object.keys(patterns).map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
          <label className="text-sm text-gray-500">
            {minutes}m
            <input
              className="ml-2 align-middle"
              type="range"
              min={1}
              max={5}
              value={minutes}
              onChange={(e) => setMinutes(Number(e.target.value))}
            />
          </label>
        </div>
      </div>

      <div className="flex flex-col items-center gap-3">
        <div
          className="w-40 h-40 rounded-full bg-purple-200 flex items-center justify-center transition-transform duration-700"
          style={{ transform: `scale(${scale})` }}
        >
          <div className="text-lg font-semibold text-purple-800">{phase}</div>
        </div>
        <div className="text-3xl font-mono">{left}</div>

        <div className="w-full h-2 bg-gray-200 rounded-full overflow-hidden">
          <div
            className="h-full bg-purple-500"
            style={{ width: `${Math.min(100, (elapsed / totalSeconds) * 100)}%` }}
          />
        </div>

        <div className="flex gap-2">
          {!finished && (
            <button
              onClick={() => setRunning((r) => !r)}
              className="px-3 py-1.5 rounded-lg text-sm bg-white text-purple-700 border"
            >
              {running ? "Pause" : "Resume"}
            </button>
          )}
          <button
            onClick={() => {
              const [i] = patterns[patternName];
              setElapsed(0);
              setPhaseLeft(["Inhale", i]);
              setRunning(true);
            }}
            className="px-3 py-1.5 rounded-lg text-sm bg-purple-600 text-white"
          >
            Restart
          </button>
        </div>

        {finished && (
          <div className="text-sm text-green-700 bg-green-100 px-3 py-1 rounded-lg">
            Nice! Breath session complete.
          </div>
        )}
      </div>
    </div>
  );
}

function Schulte({ onBack }) {
  const nums = React.useMemo(() => {
    const arr = Array.from({ length: 25 }, (_, i) => i + 1);
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }, []);
  const [next, setNext] = useState(1);
  const [start] = useState(Date.now());
  const [doneAt, setDoneAt] = useState(null);

  const click = (n) => {
    if (n === next) {
      if (n === 25) setDoneAt(Date.now());
      setNext((v) => v + 1);
    }
  };
  const elapsed = doneAt
    ? Math.floor((doneAt - start) / 1000)
    : Math.floor((Date.now() - start) / 1000);

  return (
    <div className="mt-2">
      <div className="flex items-center justify-between mb-2">
        <div className="text-sm text-gray-500">Tap 1 → 25</div>
        <button onClick={onBack} className="text-sm text-purple-700">
          Back
        </button>
      </div>
      <div className="grid grid-cols-5 gap-2">
        {nums.map((n) => (
          <button
            key={n}
            onClick={() => click(n)}
            className={`aspect-square rounded-lg text-lg font-semibold ${
              n < next ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-700"
            }`}
          >
            {n}
          </button>
        ))}
      </div>
      <div className="mt-3 text-sm">Time: {fmt(elapsed)}</div>
    </div>
  );
}

function Bubbles({ onBack }) {
  const [popped, setPopped] = useState(0);
  return (
    <div className="mt-2">
      <div className="flex items-center justify-between mb-2">
        <div className="text-sm text-gray-500">Pop 15 bubbles</div>
        <button onClick={onBack} className="text-sm text-purple-700">
          Back
        </button>
      </div>
      <div className="h-48 rounded-xl bg-gradient-to-br from-sky-100 to-indigo-100 relative overflow-hidden">
        {Array.from({ length: 15 }).map((_, i) => (
          <Bubble key={i} onPop={() => setPopped((x) => x + 1)} />
        ))}
        <div className="absolute bottom-2 right-3 text-sm">{popped}/15</div>
      </div>
    </div>
  );
}

function Bubble({ onPop }) {
  const [gone, setGone] = useState(false);
  const style = {
    left: `${Math.random() * 90 + 5}%`,
    top: `${Math.random() * 60 + 10}%`,
  };
  if (gone) return null;
  return (
    <button
      style={style}
      onClick={() => {
        setGone(true);
        onPop();
      }}
      className="absolute w-8 h-8 rounded-full bg-white/70 backdrop-blur border border-white/60 shadow"
      title="pop!"
    />
  );
}
