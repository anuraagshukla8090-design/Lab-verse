import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Boxes,
  Camera,
  ChevronsLeft,
  Footprints,
  Info,
  LayoutGrid,
  Minus,
  Plus,
  RotateCcw,
  RotateCw,
  Search,
  ShieldAlert,
  X,
} from "lucide-react";
import { LabScene } from "@/lib/lab3d/LabScene";

const inRect = ([x0, z0, x1, z1], [x, z]) => x >= x0 && x <= x1 && z >= z0 && z <= z1;
const isWide = () => window.innerWidth >= 768;
const isTouch = window.matchMedia("(pointer: coarse)").matches || navigator.maxTouchPoints > 0 && window.innerWidth < 768;
/** Panel width + margin (19.25rem) in px, following the visitor's font size. */
const panelInset = () => 19.25 * parseFloat(getComputedStyle(document.documentElement).fontSize);

/**
 * Lab3DView — interactive 3D model of the whole lab.
 *
 * Props:
 *   layout            GET /lab-layout response
 *   labConfig         scene graph, used to link machines to their 360° photos
 *   machines          machine map keyed by machine_id
 *   currentScene      360° scene the visitor came from (highlighted on the floor)
 *   onMachineClick    (machineId, fallbackName) → open the machine sheet
 *   onInventoryClick  (rack) → open the inventory sheet
 *   onOpenPanorama    (sceneId) → switch to the 360° photo
 */
export default function Lab3DView({
  layout, labConfig, machines, currentScene, onMachineClick, onInventoryClick, onOpenPanorama,
}) {
  const mountRef = useRef(null);
  const sceneRef = useRef(null);
  const markerRef = useRef(null);
  const [mode, setMode] = useState("overview");
  const [picked, setPicked] = useState(null);
  const [query, setQuery] = useState("");
  const [panelOpen, setPanelOpen] = useState(isWide);
  const [failed, setFailed] = useState(false);

  const nameOf = useCallback((m) => machines[m.machine_id]?.name || m.name || m.machine_id, [machines]);
  const nodeName = useCallback((id) => labConfig.scenes[id]?.label || id, [labConfig]);

  // ── Engine lifecycle ────────────────────────────────────────────────────────
  useEffect(() => {
    let scene;
    try {
      scene = new LabScene(mountRef.current, layout, {
        machineName: nameOf,
        nodeName,
        onPick: setPicked,
        onCamera: ({ x, z, yaw }) =>
          markerRef.current?.setAttribute("transform", `translate(${x} ${z}) rotate(${(-yaw * 180) / Math.PI})`),
      });
    } catch (err) {
      console.error("[LabVerse] 3D view failed to start:", err);
      queueMicrotask(() => setFailed(true));
      return;
    }
    sceneRef.current = scene;
    return () => {
      scene.dispose();
      sceneRef.current = null;
    };
  }, [layout, nameOf, nodeName]);

  useEffect(() => sceneRef.current?.setCurrentNode(currentScene), [currentScene]);
  useEffect(() => sceneRef.current?.select(picked), [picked]);
  useEffect(() => {
    sceneRef.current?.setInset(panelOpen && isWide() ? panelInset() : 0);
    sceneRef.current?.showAll(true);
    // Re-frame only once: later toggles must not throw away the visitor's view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const togglePanel = (open) => {
    setPanelOpen(open);
    sceneRef.current?.setInset(open && isWide() ? panelInset() : 0);
  };

  const go = (pick) => {
    setPicked(pick);
    sceneRef.current?.focus(pick);
    if (!isWide()) togglePanel(false);
  };

  const changeMode = (next) => {
    setMode(next);
    sceneRef.current?.setMode(next, picked?.kind === "node" ? picked.id : currentScene);
  };

  const showAll = () => {
    setPicked(null);
    setMode("overview");
    sceneRef.current?.showAll();
  };

  // ── Machine finder ──────────────────────────────────────────────────────────
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return layout.zones
      .map((zone) => {
        const entries = new Map();
        const add = (key, name, search, pick) => {
          if (q && !search.toLowerCase().includes(q)) return;
          if (!entries.has(key)) entries.set(key, { key, name, picks: [] });
          entries.get(key).picks.push(pick);
        };
        layout.machines.forEach((m, index) => {
          if (!inRect(zone.rect, m.pos)) return;
          const info = machines[m.machine_id];
          const name = nameOf(m);
          add(m.machine_id, name, [name, info?.category, ...(info?.tags || [])].join(" ").replace(/_/g, " "), { kind: "machine", index });
        });
        layout.racks.forEach((r, index) => {
          if (inRect(zone.rect, r.pos)) add(r.rack_id, r.name, `${r.name} inventory`, { kind: "rack", index });
        });
        return { zone, entries: [...entries.values()].sort((a, b) => a.name.localeCompare(b.name)) };
      })
      .filter((g) => g.entries.length || !q);
  }, [layout, machines, nameOf, query]);

  const isPicked = (p) => picked && p.kind === picked.kind && p.index === picked.index;

  /** Several identical units: each click moves on to the next one. */
  const pickEntry = (entry) => {
    const at = entry.picks.findIndex(isPicked);
    go(entry.picks[(at + 1) % entry.picks.length]);
  };

  // ── Selection card ──────────────────────────────────────────────────────────
  const card = useMemo(() => {
    if (!picked) return null;
    const at = { machine: layout.machines, rack: layout.racks }[picked.kind]?.[picked.index]?.pos ?? layout.nodes[picked.id];
    const zone = layout.zones.find((z) => inRect(z.rect, at));
    if (picked.kind === "node") return { title: nodeName(picked.id), zone, scene: picked.id };

    const item = (picked.kind === "machine" ? layout.machines : layout.racks)[picked.index];
    // Nearest photo in the same room, preferring those that show this machine.
    const [scene] = Object.entries(layout.nodes)
      .filter(([, p]) => inRect(zone.rect, p))
      .map(([id, p]) => [
        id,
        Math.hypot(p[0] - at[0], p[1] - at[1]) +
          (labConfig.scenes[id]?.machines?.some((m) => m.machine_id === item.machine_id) ? 0 : 100),
      ])
      .sort((a, b) => a[1] - b[1])[0] || [];
    if (picked.kind === "rack") return { title: item.name, zone, scene, rack: item };
    const info = machines[item.machine_id];
    return { title: nameOf(item), zone, scene, machine: item, text: info?.description, supervised: info?.supervision_required };
  }, [picked, layout, labConfig, machines, nameOf, nodeName]);

  if (failed) {
    return (
      <div className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-slate-300">
        Your browser could not start 3D graphics. Switch back to the 360° view, or enable hardware acceleration.
      </div>
    );
  }

  const [bx0, bz0, bx1, bz1] = [0, 1, 2, 3].map((i) =>
    Math[i < 2 ? "min" : "max"](...layout.zones.map((z) => z.rect[i]))
  );
  const iconBtn =
    "flex h-9 w-9 items-center justify-center rounded-lg text-slate-300 hover:bg-white/10 hover:text-white transition-colors cursor-pointer";
  const modeBtn = (active) =>
    `flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 sm:px-3 text-xs font-semibold transition-colors cursor-pointer ${
      active ? "bg-blue-600 text-white" : "text-slate-300 hover:bg-white/10 hover:text-white"
    }`;

  return (
    <div className="absolute inset-0">
      <div ref={mountRef} className="absolute inset-0 overflow-hidden" aria-label="3D model of the laboratory" />

      {/* ---- Machine finder ---- */}
      {panelOpen ? (
        <aside
          className="absolute left-5 top-20 bottom-20 z-20 flex w-72 max-w-[calc(100vw-2.5rem)] flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#0d1117]/90 backdrop-blur-md shadow-2xl"
          aria-label="Find a machine"
        >
          <div className="flex items-center gap-1 border-b border-white/10 p-2">
            <label className="flex flex-1 items-center gap-2 rounded-lg bg-white/5 px-2.5 focus-within:ring-1 focus-within:ring-blue-400">
              <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <input
                id="lab3d-search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  const first = groups.find((g) => g.entries.length)?.entries[0];
                  if (e.key === "Enter" && query.trim() && first) pickEntry(first);
                }}
                placeholder="Find a machine"
                aria-label="Find a machine"
                className="w-full bg-transparent py-2 text-sm text-white placeholder:text-slate-400 outline-none"
              />
              {query && (
                <button onClick={() => setQuery("")} aria-label="Clear search" className="text-slate-400 hover:text-white cursor-pointer">
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </label>
            <button onClick={() => togglePanel(false)} aria-label="Hide machine list" title="Hide list" className={iconBtn}>
              <ChevronsLeft className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-2 [color-scheme:dark]">
            {!groups.length && (
              <p className="px-2 py-6 text-center text-xs text-slate-400">No machine matches “{query}”.</p>
            )}
            {groups.map(({ zone, entries }) => (
              <section key={zone.id} className="mb-2">
                <button
                  onClick={() => {
                    setPicked(null);
                    sceneRef.current?.focusZone(zone.id);
                    if (!isWide()) togglePanel(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-semibold text-white hover:bg-white/10 cursor-pointer"
                >
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: zone.color }} />
                  <span className="flex-1 truncate">{zone.name}</span>
                </button>
                {entries.map((entry) => (
                  <button
                    key={entry.key}
                    onClick={() => pickEntry(entry)}
                    aria-pressed={entry.picks.some(isPicked)}
                    className={`flex w-full items-center gap-2 rounded-lg py-1.5 pl-6 pr-2 text-left text-xs transition-colors cursor-pointer ${
                      entry.picks.some(isPicked) ? "bg-cyan-500/20 text-cyan-200" : "text-slate-300 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    <span className="flex-1 truncate">{entry.name}</span>
                    {entry.picks.length > 1 && <span className="text-slate-400">×{entry.picks.length}</span>}
                  </button>
                ))}
              </section>
            ))}
          </div>
        </aside>
      ) : (
        <button
          onClick={() => togglePanel(true)}
          className="absolute left-5 top-20 z-20 flex items-center gap-2 rounded-xl border border-white/15 bg-black/70 px-3 py-2 text-xs font-semibold text-slate-200 backdrop-blur-md hover:text-white cursor-pointer"
        >
          <Search className="h-3.5 w-3.5 text-blue-400" /> Find a machine
        </button>
      )}

      {/* ---- Mini-map (walking only) ---- */}
      {mode === "walk" && (
        <svg
          viewBox={`${bx0 - 1} ${bz0 - 1} ${bx1 - bx0 + 2} ${bz1 - bz0 + 2}`}
          className="absolute right-5 top-20 z-20 h-40 sm:h-56 rounded-xl border border-white/15 bg-[#0d1117]/90 p-1 backdrop-blur-md"
          role="group"
          aria-label="Mini-map: choose a room to go there"
        >
          {layout.zones.map((z) => (
            <rect
              key={z.id}
              x={z.rect[0]} y={z.rect[1]} width={z.rect[2] - z.rect[0]} height={z.rect[3] - z.rect[1]}
              fill={z.color} fillOpacity="0.28" stroke={z.color} strokeWidth="0.2"
              className="cursor-pointer hover:[fill-opacity:0.5]"
              onClick={() => sceneRef.current?.focusZone(z.id)}
            >
              <title>{z.name}</title>
            </rect>
          ))}
          <g ref={markerRef} className="pointer-events-none">
            <path d="M0 0 L-2.2 4.2 L2.2 4.2 Z" fill="#fff" fillOpacity="0.35" />
            <circle r="0.75" fill="#fff" stroke="#0d1117" strokeWidth="0.25" />
          </g>
        </svg>
      )}

      {/* ---- Bottom centre: selection card + view controls ---- */}
      <div
        className={`pointer-events-none absolute bottom-20 right-0 z-10 flex flex-col items-center gap-2 px-4 lg:bottom-5 ${
          panelOpen ? "left-0 md:left-[19.25rem]" : "left-0"
        }`}
      >
        {card && (
          <div
            className="pointer-events-auto w-full max-w-sm rounded-2xl border border-white/15 bg-[#0d1117]/95 p-3.5 shadow-2xl backdrop-blur-md animate-fade-in"
            role="status"
          >
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-white">{card.title}</p>
                <p className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-400">
                  <span className="h-1.5 w-1.5 rounded-full" style={{ background: card.zone?.color }} />
                  {card.zone?.name}
                </p>
              </div>
              <button onClick={() => setPicked(null)} aria-label="Close" className="text-slate-400 hover:text-white cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>
            {card.text && <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-slate-300">{card.text}</p>}
            {card.supervised && (
              <p className="mt-2 flex items-center gap-1.5 text-xs text-amber-300">
                <ShieldAlert className="h-3.5 w-3.5" /> Supervision required
              </p>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              {card.machine && (
                <button
                  onClick={() => onMachineClick(card.machine.machine_id, card.title)}
                  className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-500 cursor-pointer"
                >
                  <Info className="h-3.5 w-3.5" /> Details & Ask AI
                </button>
              )}
              {card.rack && (
                <button
                  onClick={() => onInventoryClick(card.rack)}
                  className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-500 cursor-pointer"
                >
                  <Boxes className="h-3.5 w-3.5" /> See what’s in stock
                </button>
              )}
              {card.scene && (
                <button
                  onClick={() => onOpenPanorama(card.scene)}
                  className="flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10 cursor-pointer"
                >
                  <Camera className="h-3.5 w-3.5" /> Open 360° photo
                </button>
              )}
            </div>
          </div>
        )}

        <p className="rounded-full bg-black/60 px-3 py-1 text-center text-[11px] text-slate-300">
          {mode === "walk"
            ? isTouch ? "Tap the floor to walk there · drag to look" : "Click the floor to walk there · drag to look · W A S D or arrow keys"
            : isTouch ? "Drag to move · two fingers to zoom and rotate" : "Drag to move · right-drag to rotate · scroll to zoom · click a room or machine"}
        </p>

        <div className="pointer-events-auto flex items-center gap-1 rounded-xl border border-white/15 bg-black/80 p-1 shadow-2xl backdrop-blur-md">
          <button onClick={() => mode !== "overview" && changeMode("overview")} aria-pressed={mode === "overview"} className={modeBtn(mode === "overview")}>
            <LayoutGrid className="h-3.5 w-3.5" /> Overview
          </button>
          <button onClick={() => mode !== "walk" && changeMode("walk")} aria-pressed={mode === "walk"} className={modeBtn(mode === "walk")}>
            <Footprints className="h-3.5 w-3.5" /> Walk
          </button>
          <span className="mx-0.5 h-5 w-px bg-white/15" />
          <button onClick={() => sceneRef.current?.rotate(1)} aria-label="Turn left" title="Turn left" className={iconBtn}>
            <RotateCcw className="h-4 w-4" />
          </button>
          <button onClick={() => sceneRef.current?.rotate(-1)} aria-label="Turn right" title="Turn right" className={iconBtn}>
            <RotateCw className="h-4 w-4" />
          </button>
          {mode === "overview" && (
            <>
              <button onClick={() => sceneRef.current?.zoom(0.65)} aria-label="Zoom in" title="Zoom in" className={`${iconBtn} max-sm:hidden`}>
                <Plus className="h-4 w-4" />
              </button>
              <button onClick={() => sceneRef.current?.zoom(1.5)} aria-label="Zoom out" title="Zoom out" className={`${iconBtn} max-sm:hidden`}>
                <Minus className="h-4 w-4" />
              </button>
            </>
          )}
          <button onClick={showAll} className={modeBtn(false)} title="Show the whole lab">
            Whole lab
          </button>
        </div>
      </div>
    </div>
  );
}
