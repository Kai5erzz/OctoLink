import React from "react";
import type { WatchVariable, DashboardWidgetType } from "../../types";

// ── Expression Drag Source ──────────────────────────────────────────────
export function ExpressionDragSource({ expression, valueType, source, label, typeName, shape, className, children, onClick, onBeginDrag }: { expression: string; valueType?: WatchVariable["value_type"]; source: "watch"|"symbol"|"recent"|"quickTemplate"|"manual"|"stream"; label?: string; typeName?: string|null; shape?: number[]; className?: string; children: React.ReactNode; onClick?: () => void; onBeginDrag: (e: React.PointerEvent, payload: {expression:string;valueType?:WatchVariable["value_type"];source:string;label:string;typeName?:string|null;shape?:number[]}) => void; }) {
  const payload = { expression, valueType, source, label: label || expression.split(".").pop() || expression, typeName, shape };
  const start = (e: React.PointerEvent) => { if (e.button !== 0) return; const t = e.target as HTMLElement; if (t.closest("button,input,select,textarea,a,[contenteditable],.allow-text-select")) return; e.preventDefault(); e.stopPropagation(); window.getSelection()?.removeAllRanges(); try { (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId); } catch {} document.body.classList.add("octolink-expr-dragging"); document.documentElement.classList.add("octolink-no-select"); onBeginDrag(e, payload); };
  return (
    <span className={`expression-drag-source no-text-select ${className ?? ""}`}
      draggable={false}
      onDragStart={(e) => e.preventDefault()}
      onPointerDown={start}
      onClick={onClick}
      title="Drag to bind"
    >
      <span className="expression-drag-handle">⋮⋮</span>
      <span className="expression-drag-label">{children}</span>
    </span>
  );
}

// ── Widget Catalog Preview (static mock examples) ────────────────────────
export function WidgetCatalogPreview({ type }: { type: DashboardWidgetType }) {
  switch (type) {
    case "live_plot":
      return <div className="widget-preview-plot"><svg width="80" height="72" viewBox="0 0 80 72"><polyline points="0,60 12,50 24,30 36,45 48,20 60,35 72,15 80,25" fill="none" stroke="#d97706" strokeWidth="2"/><polyline points="0,50 12,55 24,40 36,35 48,25 60,20 72,30 80,22" fill="none" stroke="#b85f00" strokeWidth="1.5" opacity="0.6"/></svg></div>;
    case "numeric_card":
      return <div className="widget-preview-numeric"><span className="preview-num">42.37</span><span className="preview-unit">rpm</span><span className="badge badge-ok" style={{fontSize:"0.55em"}}>OK</span></div>;
    case "bitfield":
      return <div className="widget-preview-bitfield">{[...Array(8)].map((_,i)=><span key={i} className="preview-bit" style={{background:(i%3===0||i===5)?"#d97706":"#eee7da"}}/>)}</div>;
    case "bar_array":
      return <div className="widget-preview-bars">{[{w:90},{w:55},{w:75},{w:40}].map((b,i)=><div key={i} className="preview-bar-track"><div className="preview-bar-fill" style={{width:`${b.w}%`}}/></div>)}</div>;
    case "matrix":
      return <div className="widget-preview-matrix">{[...Array(16)].map((_,i)=><span key={i} className="preview-matrix-cell" style={{background:i%5===0?"#d97706":i%3===0?"#ccc":"#eee7da"}}/>)}</div>;
    case "status_led":
      return <div className="widget-preview-led"><span className="preview-led on"/> <span style={{fontSize:"0.7em",fontWeight:600}}>READY</span></div>;
    case "variable_writer":
      return <div className="widget-preview-numeric"><span className="preview-num" style={{fontSize:"1em"}}>1500</span><span className="preview-unit">write</span><span className="badge badge-ok" style={{fontSize:"0.55em"}}>OK</span></div>;
    case "raw_text":
      return <div className="widget-preview-raw"><span className="preview-raw-line">uwTick = 123456</span><span className="preview-raw-line">yaw = 3.14</span></div>;
    default:
      return <div className="widget-preview-empty">?</div>;
  }
}
