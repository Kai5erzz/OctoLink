interface MultiSelectionInspectorProps {
  t: Record<string, string>;
  selectedCount: number;
  onTidyArrange: () => void;
  onAlignSelected: (side: "left" | "top" | "right" | "bottom") => void;
  onDistributeSelected: (dir: "horizontal" | "vertical") => void;
  onEqualizeSelected: (axis: "width" | "height" | "both") => void;
  onDuplicateSelected: () => void;
  onDeleteSelected: () => void;
}

export function MultiSelectionInspector({
  t,
  selectedCount,
  onTidyArrange,
  onAlignSelected,
  onDistributeSelected,
  onEqualizeSelected,
  onDuplicateSelected,
  onDeleteSelected,
}: MultiSelectionInspectorProps) {
  return (
    <div className="panel multi-selection-inspector">
      <h3 className="panel-title">{selectedCount} widgets selected</h3>
      <div className="multi-selection-actions" style={{display:"flex",flexDirection:"column",gap:4}}>
        <button className="btn-sm btn-secondary" onClick={onTidyArrange}>{t.tidyArrange||"Tidy Arrange"}</button>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:4}}>
          <button className="btn-sm btn-secondary" onClick={()=>onAlignSelected("left")}>{t.alignLeft||"Align L"}</button>
          <button className="btn-sm btn-secondary" onClick={()=>onAlignSelected("top")}>{t.alignTop||"Align T"}</button>
          <button className="btn-sm btn-secondary" onClick={()=>onAlignSelected("right")}>{t.alignRight||"Align R"}</button>
          <button className="btn-sm btn-secondary" onClick={()=>onAlignSelected("bottom")}>{t.alignBottom||"Align B"}</button>
        </div>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:4}}>
          <button className="btn-sm btn-secondary" onClick={()=>onDistributeSelected("horizontal")}>{t.distributeHorizontal||"Distribute H"}</button>
          <button className="btn-sm btn-secondary" onClick={()=>onDistributeSelected("vertical")}>{t.distributeVertical||"Distribute V"}</button>
        </div>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:4}}>
          <button className="btn-sm btn-secondary" onClick={()=>onEqualizeSelected("width")}>{t.equalizeWidth||"=W"}</button>
          <button className="btn-sm btn-secondary" onClick={()=>onEqualizeSelected("height")}>{t.equalizeHeight||"=H"}</button>
          <button className="btn-sm btn-secondary" onClick={()=>onEqualizeSelected("both")}>{t.equalizeBoth||"=Both"}</button>
        </div>
        <div style={{display:"flex",gap:4}}>
          <button className="btn-sm btn-secondary" style={{flex:1}} onClick={onDuplicateSelected}>{t.duplicateSelectedWidgets||"Duplicate"}</button>
          <button className="btn-sm btn-danger" style={{flex:1}} onClick={onDeleteSelected}>{t.deleteSelectedWidgets||"Delete"}</button>
        </div>
      </div>
    </div>
  );
}
