import type { WatchVariable } from "../../types";

interface WatchQuickBarProps {
  language: string;
  t: Record<string, string>;
  watchRunning: boolean;
  watchVars: WatchVariable[];
  watchInput: string;
  valueType: WatchVariable["value_type"] | "auto";
  watchInterval: number;
  watchError: string;
  lastPollStatus: string;
  lastPollElapsed: number | null;
  onWatchInputChange: (value: string) => void;
  onValueTypeChange: (value: WatchVariable["value_type"] | "auto") => void;
  onWatchIntervalChange: (interval: number) => void;
  onAddWatch: () => void;
  onStartWatch: () => void;
  onStopWatch: () => void;
  onClearWatch: () => void;
}

export function WatchQuickBar({
  language,
  t,
  watchRunning,
  watchVars,
  watchInput,
  valueType,
  watchInterval,
  watchError,
  lastPollStatus,
  lastPollElapsed,
  onWatchInputChange,
  onValueTypeChange,
  onWatchIntervalChange,
  onAddWatch,
  onStartWatch,
  onStopWatch,
  onClearWatch,
}: WatchQuickBarProps) {
  return (
    <div className="watch-quickbar">
      <div className="watch-quickbar-left">
        <span className="watch-quickbar-title">{t.watchVariables || "Watch"}</span>
        <span className={`watch-status-pill ${watchRunning ? "running" : "stopped"}`}>
          {watchRunning ? t.running : t.watchStopped}
        </span>
        <span className="watch-quickbar-stat">
          {watchVars.filter(v => v.enabled).length}/{watchVars.length}
        </span>
        {lastPollStatus && (
          <span className={`watch-status-pill ${lastPollStatus === "ok" ? "running" : lastPollStatus === "error" ? "stopped" : ""}`} title={watchError || undefined}>
            {lastPollStatus === "starting" ? (language === "zh" ? "启动中" : "Starting") : lastPollStatus}
            {lastPollElapsed != null ? ` ${lastPollElapsed}ms` : ""}
          </span>
        )}
        {watchError && <span className="watch-quickbar-error" title={watchError}>{watchError}</span>}
      </div>
      <div className="watch-quickbar-actions">
        <input className="watch-quick-add-input" value={watchInput} onChange={(e) => onWatchInputChange(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") onAddWatch(); }}
          placeholder={language === "zh" ? "添加监视表达式..." : "Add watch expression..."} />
        <select className="watch-quick-type-select" value={valueType} onChange={(e) => onValueTypeChange(e.target.value as WatchVariable["value_type"] | "auto")}>
          <option value="auto">auto</option><option value="float">float</option><option value="u32">u32</option><option value="i32">i32</option>
          <option value="u16">u16</option><option value="i16">i16</option><option value="u8">u8</option><option value="i8">i8</option><option value="raw">raw</option>
        </select>
        <button onClick={onAddWatch} disabled={!watchInput.trim()}>{t.addWatch}</button>
        <button className="btn-accent" onClick={onStartWatch} disabled={watchRunning || watchVars.length === 0}>{t.startWatch}</button>
        <button onClick={onStopWatch} disabled={!watchRunning}>{t.stopWatch}</button>
        <button onClick={onClearWatch} disabled={watchVars.length === 0}>{language === "zh" ? "清空监视" : "Clear Watch"}</button>
        <label className="watch-quick-interval">
          {t.interval}
          <input type="number" value={watchInterval} onChange={(e) => onWatchIntervalChange(Number(e.target.value) || 500)} min={50} max={10000} />
        </label>
      </div>
    </div>
  );
}
